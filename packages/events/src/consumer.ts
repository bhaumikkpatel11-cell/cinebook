import {
  EventEnvelopeBase,
  EventSchemaByType,
  STREAM_DLQ,
  type CineBookEvent,
} from '@cinebook/contracts/events';
import { withTransaction, type Pool, type PoolClient } from '@cinebook/db';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';

export type EventHandler<T = CineBookEvent> = (event: T, client: PoolClient) => Promise<void>;
export type StatelessEventHandler<T = CineBookEvent> = (event: T) => Promise<void>;

export type EventHandlerMap = {
  [K in CineBookEvent['type']]?: EventHandler<Extract<CineBookEvent, { type: K }>>;
};

export type StatelessEventHandlerMap = {
  [K in CineBookEvent['type']]?: StatelessEventHandler<Extract<CineBookEvent, { type: K }>>;
};

interface StreamConsumerBaseOptions {
  redis: RedisClient;
  stream: string;
  group: string;
  consumer: string;
  logger: Logger;
  concurrency?: number;
  maxDeliveries?: number;
  claimIdleMs?: number;
  claimIntervalMs?: number;
  blockMs?: number;
  batchCount?: number;
  dlqStream?: string;
}

export interface DbStreamConsumerOptions extends StreamConsumerBaseOptions {
  pool: Pool;
  handlers: EventHandlerMap;
}

export interface StatelessStreamConsumerOptions extends StreamConsumerBaseOptions {
  pool?: undefined;
  handlers: StatelessEventHandlerMap;
}

export type StreamConsumerOptions = DbStreamConsumerOptions | StatelessStreamConsumerOptions;

export interface StreamConsumer {
  start(): Promise<void>;
  stop(): Promise<void>;
}

type StreamEntry = [id: string, fields: string[]];

function extractEventField(fields: string[]): string | null {
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i] === 'event') {
      return fields[i + 1] ?? null;
    }
  }
  return null;
}

function isBusyGroupError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('BUSYGROUP');
}

function isNoGroupError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('NOGROUP');
}

export function createConsumer(options: StreamConsumerOptions): StreamConsumer {
  const {
    redis,
    pool,
    stream,
    group,
    consumer,
    handlers,
    logger,
    concurrency = 4,
    maxDeliveries = 5,
    claimIdleMs = 30_000,
    claimIntervalMs = 15_000,
    blockMs = 5_000,
    batchCount = 10,
    dlqStream = STREAM_DLQ,
  } = options;

  let running = false;
  let blockClient: RedisClient | null = null;
  let readLoopPromise: Promise<void> | null = null;
  let claimTimer: NodeJS.Timeout | null = null;
  let activeClaimPromise: Promise<void> | null = null;
  const inFlight = new Set<Promise<void>>();

  async function ensureGroup(): Promise<void> {
    try {
      await redis.xgroup('CREATE', stream, group, '0', 'MKSTREAM');
    } catch (err) {
      if (!isBusyGroupError(err)) {
        throw err;
      }
    }
  }

  async function sendToDlq(messageId: string, rawEvent: string, errorText: string): Promise<void> {
    await redis.xadd(
      dlqStream,
      'MAXLEN',
      '~',
      '10000',
      '*',
      'stream',
      stream,
      'group',
      group,
      'messageId',
      messageId,
      'error',
      errorText.slice(0, 1000),
      'event',
      rawEvent,
    );
    await redis.xack(stream, group, messageId);
    logger.warn({ stream, group, messageId, errorText }, 'Moved message to DLQ and acked');
  }

  async function getDeliveryCount(messageId: string): Promise<number> {
    const rows = (await redis.xpending(stream, group, messageId, messageId, 1)) as Array<
      [string, string, number, number]
    >;
    const entry = rows[0];
    if (!entry) return 1;
    const count = Number(entry[3]);
    return Number.isFinite(count) && count > 0 ? count : 1;
  }

  async function processMessage(messageId: string, fields: string[]): Promise<void> {
    const rawEvent = extractEventField(fields);
    if (!rawEvent) {
      await sendToDlq(messageId, JSON.stringify(fields), 'Missing event field');
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawEvent);
    } catch (err) {
      await sendToDlq(
        messageId,
        rawEvent,
        `Malformed JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    const baseResult = EventEnvelopeBase.safeParse(parsedJson);
    if (!baseResult.success) {
      await sendToDlq(messageId, rawEvent, `Invalid envelope: ${baseResult.error.message}`);
      return;
    }

    const eventType = baseResult.data.type;
    const handler = (handlers as Record<string, EventHandler<CineBookEvent> | undefined>)[
      eventType
    ];
    if (!handler) {
      logger.debug({ stream, group, messageId, eventType }, 'Ignoring unknown/unhandled event');
      await redis.xack(stream, group, messageId);
      return;
    }

    const schema = (
      EventSchemaByType as Record<
        string,
        { safeParse: (v: unknown) => { success: boolean; data?: CineBookEvent; error?: Error } }
      >
    )[eventType];
    if (!schema) {
      logger.debug({ stream, group, messageId, eventType }, 'No schema for event type; acking');
      await redis.xack(stream, group, messageId);
      return;
    }

    const eventResult = schema.safeParse(parsedJson);
    if (!eventResult.success || !eventResult.data) {
      await sendToDlq(
        messageId,
        rawEvent,
        `Invalid ${eventType} payload: ${eventResult.error?.message ?? 'validation failed'}`,
      );
      return;
    }

    const typedEvent = eventResult.data;

    try {
      if (pool) {
        await withTransaction(pool, async (client) => {
          const inboxRes = await client.query<{ event_id: string }>(
            `INSERT INTO processed_events (event_id)
             VALUES ($1)
             ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id`,
            [typedEvent.eventId],
          );
          if (inboxRes.rowCount === 0) {
            logger.debug(
              { stream, group, messageId, eventId: typedEvent.eventId, eventType },
              'Skipping already processed event (inbox dedupe)',
            );
            return;
          }
          await handler(typedEvent, client);
        });
      } else {
        await (handler as StatelessEventHandler<CineBookEvent>)(typedEvent);
      }

      await redis.xack(stream, group, messageId);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const deliveries = await getDeliveryCount(messageId).catch(() => 1);
      logger.warn(
        { err, stream, group, messageId, eventId: typedEvent.eventId, eventType, deliveries },
        'Event handler failed',
      );
      if (deliveries >= maxDeliveries) {
        await sendToDlq(
          messageId,
          rawEvent,
          `Max deliveries (${maxDeliveries}) exceeded: ${errMsg}`,
        );
      }
    }
  }

  function dispatchEntries(entries: StreamEntry[]): Promise<void>[] {
    const started: Promise<void>[] = [];
    for (const [id, fields] of entries) {
      const p = processMessage(id, fields).finally(() => {
        inFlight.delete(p);
      });
      inFlight.add(p);
      started.push(p);
    }
    return started;
  }

  async function waitForCapacity(limit: number): Promise<void> {
    while (inFlight.size >= limit && running) {
      await Promise.race(inFlight);
    }
  }

  async function runClaimPass(): Promise<void> {
    if (!running) return;
    try {
      let cursor = '0-0';
      do {
        if (!running) return;
        const reply = (await redis.xautoclaim(
          stream,
          group,
          consumer,
          claimIdleMs,
          cursor,
          'COUNT',
          batchCount,
        )) as [string, StreamEntry[], ...unknown[]];

        cursor = reply[0] ?? '0-0';
        const claimed = reply[1] ?? [];
        if (claimed.length === 0) break;

        for (const entry of claimed) {
          if (!running) break;
          await waitForCapacity(concurrency);
          dispatchEntries([entry]);
        }
      } while (cursor !== '0-0');
    } catch (err) {
      if (isNoGroupError(err)) {
        await ensureGroup().catch(() => undefined);
        return;
      }
      logger.warn({ err, stream, group, consumer }, 'XAUTOCLAIM pass failed');
    }
  }

  function scheduleClaim() {
    if (!running) return;
    claimTimer = setTimeout(() => {
      claimTimer = null;
      if (!running) return;
      const p = runClaimPass().finally(() => {
        if (activeClaimPromise === p) {
          activeClaimPromise = null;
        }
        scheduleClaim();
      });
      activeClaimPromise = p;
    }, claimIntervalMs);
    claimTimer.unref();
  }

  async function readLoop(): Promise<void> {
    while (running) {
      await waitForCapacity(concurrency);
      if (!running) break;

      const availableSlots = Math.max(1, Math.min(batchCount, concurrency - inFlight.size));
      try {
        const result = (await blockClient!.xreadgroup(
          'GROUP',
          group,
          consumer,
          'COUNT',
          availableSlots,
          'BLOCK',
          blockMs,
          'STREAMS',
          stream,
          '>',
        )) as Array<[string, StreamEntry[]]> | null;

        if (!result || result.length === 0) continue;
        const entries = result[0]?.[1] ?? [];
        if (entries.length > 0) {
          dispatchEntries(entries);
        }
      } catch (err) {
        if (!running) break;
        if (isNoGroupError(err)) {
          await ensureGroup().catch(() => undefined);
          continue;
        }
        logger.warn({ err, stream, group, consumer }, 'XREADGROUP error; backing off briefly');
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  return {
    async start() {
      if (running) return;
      await ensureGroup();
      running = true;

      // Dedicated connection so blocking XREADGROUP never stalls XACK/XAUTOCLAIM/relay commands.
      blockClient = redis.duplicate({
        enableOfflineQueue: true,
        commandTimeout: Math.max(blockMs + 3_000, 10_000),
      });
      await blockClient.ping();

      readLoopPromise = readLoop();
      scheduleClaim();
    },

    async stop() {
      if (!running) return;
      running = false;
      if (claimTimer) {
        clearTimeout(claimTimer);
        claimTimer = null;
      }

      // Close blocking client to unblock any pending XREADGROUP promptly.
      if (blockClient) {
        blockClient.disconnect();
        blockClient = null;
      }

      await readLoopPromise?.catch(() => undefined);
      readLoopPromise = null;
      await activeClaimPromise?.catch(() => undefined);
      activeClaimPromise = null;

      // Wait for all in-flight handlers to finish cleanly before returning.
      if (inFlight.size > 0) {
        await Promise.allSettled(Array.from(inFlight));
      }
    },
  };
}
