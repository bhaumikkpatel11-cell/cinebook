import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';

export type { Logger };

export interface RequestContext {
  requestId: string;
  userId?: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function getRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}

export function withRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return requestContext.run({ ...ctx }, fn);
}

export function updateRequestContext(partial: Partial<RequestContext>): void {
  const store = requestContext.getStore();
  if (store) {
    Object.assign(store, partial);
  }
}

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'password',
  'token',
  'refreshToken',
  '*.password',
  '*.token',
  '*.refreshToken',
] as const;

export interface CreateLoggerOptions {
  service: string;
  level?: string;
  destination?: DestinationStream;
}

const require = createRequire(import.meta.url);

function canResolvePretty(): boolean {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const { service, level = 'info', destination } = options;

  const loggerOptions: LoggerOptions = {
    level,
    base: { service },
    redact: {
      paths: [...REDACT_PATHS],
      censor: '[REDACTED]',
    },
    mixin() {
      const store = requestContext.getStore();
      if (!store) return {};
      return store.userId
        ? { requestId: store.requestId, userId: store.userId }
        : { requestId: store.requestId };
    },
  };

  if (destination) {
    return pino(loggerOptions, destination);
  }

  if (process.env.NODE_ENV === 'development' && canResolvePretty()) {
    loggerOptions.transport = {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    };
  }

  return pino(loggerOptions);
}
