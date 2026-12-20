import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { z } from 'zod';
import { Button, Card, DotHeading, useToastStore } from '@/design/components';
import { RaceGrid, type RaceDotState } from '@/design/components/RaceGrid';
import { apiFetch } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';

const StartRaceResponse = z.object({
  runId: z.string(),
});

const DemoResultEntrySchema = z.object({
  i: z.number(),
  status: z.number(),
  ms: z.number(),
  servedBy: z.string(),
});

const DemoSummarySchema = z.object({
  success: z.number(),
  conflicts: z.number(),
  other: z.number(),
  doubleBookings: z.number(),
  p50: z.number(),
  p95: z.number(),
  p99: z.number(),
  durationMs: z.number(),
  servedBy: z.record(z.string(), z.number()),
  activeRowsForSeat: z.number(),
  winnerCode: z.string().nullable(),
});

const PollRaceResponse = z.object({
  runId: z.string(),
  status: z.enum(['running', 'done']),
  n: z.number(),
  mode: z.enum(['normal', 'redis-off']),
  results: z.array(DemoResultEntrySchema),
  summary: DemoSummarySchema.nullable(),
});

type DemoSize = 100 | 500 | 1000;
type DemoMode = 'normal' | 'redis-off';
type DemoSummary = z.infer<typeof DemoSummarySchema>;

const SIZES: DemoSize[] = [100, 500, 1000];
const POLL_INTERVAL_MS = 250;

function gridColumnsForSize(n: number): number {
  if (n <= 100) return 20;
  if (n <= 500) return 25;
  return 40;
}

export default function DemoPage() {
  const pushToast = useToastStore((s) => s.push);

  const [size, setSize] = useState<DemoSize>(1000);
  const [redisOff, setRedisOff] = useState(false);
  const [running, setRunning] = useState(false);
  const [activeMode, setActiveMode] = useState<DemoMode>('normal');
  const [runId, setRunId] = useState<string | null>(null);
  const [dotStates, setDotStates] = useState<RaceDotState[]>(() =>
    Array.from({ length: 1000 }, () => 'idle'),
  );
  const [liveCounts, setLiveCounts] = useState({
    success: 0,
    conflicts: 0,
    other: 0,
    winnerServedBy: null as string | null,
    winnerIndex: null as number | null,
  });
  const [summary, setSummary] = useState<DemoSummary | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);

  const cursorRef = useRef(0);
  const statesRef = useRef<RaceDotState[]>(Array.from({ length: 1000 }, () => 'idle'));
  const pendingRafRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pendingRafRef.current !== null) {
      window.cancelAnimationFrame(pendingRafRef.current);
      pendingRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  const resetGrid = useCallback((nextSize: number) => {
    const fresh = Array.from({ length: nextSize }, () => 'idle' as RaceDotState);
    statesRef.current = fresh;
    cursorRef.current = 0;
    setDotStates(fresh);
    setLiveCounts({
      success: 0,
      conflicts: 0,
      other: 0,
      winnerServedBy: null,
      winnerIndex: null,
    });
    setSummary(null);
  }, []);

  const handleSizeChange = (nextSize: DemoSize) => {
    if (running) return;
    setSize(nextSize);
    resetGrid(nextSize);
  };

  const scheduleFlush = useCallback(
    (snapshotCounts: typeof liveCounts, nextSummary: DemoSummary | null) => {
      if (pendingRafRef.current !== null) return;
      pendingRafRef.current = window.requestAnimationFrame(() => {
        pendingRafRef.current = null;
        if (!mountedRef.current) return;
        setDotStates(statesRef.current.slice());
        setLiveCounts(snapshotCounts);
        if (nextSummary) setSummary(nextSummary);
      });
    },
    [],
  );

  const startPollingRun = useCallback(
    (targetRunId: string, expectedN: number, mode: DemoMode) => {
      stopPolling();
      setRunId(targetRunId);
      setActiveMode(mode);
      setRunning(true);
      resetGrid(expectedN);

      let localSuccess = 0;
      let localConflicts = 0;
      let localOther = 0;
      let winnerServedBy: string | null = null;
      let winnerIndex: number | null = null;

      const tick = async () => {
        if (!mountedRef.current) return;
        try {
          const data = await apiFetch(
            `/demo/race/${encodeURIComponent(targetRunId)}?since=${cursorRef.current}`,
            { schema: PollRaceResponse },
          );
          if (!mountedRef.current) return;

          // Adjust grid length if joining another user's DEMO_BUSY run of a different size.
          if (data.n > 0 && statesRef.current.length !== data.n) {
            statesRef.current = Array.from({ length: data.n }, () => 'idle' as RaceDotState);
            if (data.n === 100 || data.n === 500 || data.n === 1000) {
              setSize(data.n);
            }
          }
          setActiveMode(data.mode);

          if (data.results.length > 0) {
            for (const entry of data.results) {
              const slot = cursorRef.current;
              if (slot < statesRef.current.length) {
                statesRef.current[slot] = entry.status === 201 ? 'success' : 'rejected';
              }
              cursorRef.current += 1;

              if (entry.status === 201) {
                localSuccess += 1;
                winnerServedBy = entry.servedBy;
                winnerIndex = entry.i;
              } else if (entry.status === 409) {
                localConflicts += 1;
              } else {
                localOther += 1;
              }
            }

            scheduleFlush(
              {
                success: localSuccess,
                conflicts: localConflicts,
                other: localOther,
                winnerServedBy,
                winnerIndex,
              },
              data.summary,
            );
          } else if (data.summary) {
            setSummary(data.summary);
          }

          if (data.status === 'done') {
            setDotStates(statesRef.current.slice());
            setLiveCounts({
              success: data.summary?.success ?? localSuccess,
              conflicts: data.summary?.conflicts ?? localConflicts,
              other: data.summary?.other ?? localOther,
              winnerServedBy,
              winnerIndex,
            });
            setSummary(data.summary);
            setRunning(false);
            return;
          }
        } catch {
          // Transient poll error; retry cleanly.
        }

        pollTimerRef.current = window.setTimeout(() => {
          void tick();
        }, POLL_INTERVAL_MS);
      };

      void tick();
    },
    [resetGrid, scheduleFlush, stopPolling],
  );

  const handleRun = async () => {
    setBusyMessage(null);
    const chosenMode: DemoMode = redisOff ? 'redis-off' : 'normal';
    try {
      const res = await apiFetch('/demo/race', {
        method: 'POST',
        body: { n: size, mode: chosenMode },
        schema: StartRaceResponse,
      });
      startPollingRun(res.runId, size, chosenMode);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DEMO_BUSY') {
        const runningId =
          err.details && typeof err.details === 'object' && 'runId' in err.details
            ? String((err.details as { runId?: string }).runId ?? '')
            : '';
        if (runningId) {
          setBusyMessage('Someone else is running the demo — watching their run');
          startPollingRun(runningId, size, chosenMode);
          return;
        }
      }
      pushToast(err instanceof ApiError ? err.message : 'Unable to start demo race.', 'error');
    }
  };

  const displaySuccess = summary?.success ?? liveCounts.success;
  const displayConflicts = summary?.conflicts ?? liveCounts.conflicts;
  const displayDouble = summary?.doubleBookings ?? 0;
  const displayP95 = summary ? `${summary.p95}ms` : running ? '…' : '—';
  const servedSplit = useMemo(() => Object.entries(summary?.servedBy ?? {}), [summary?.servedBy]);

  const repoUrl = import.meta.env.VITE_REPO_URL as string | undefined;

  return (
    <main className="mx-auto flex max-w-[1200px] flex-col gap-7 px-4 py-8 sm:px-8 sm:py-10">
      {/* Hero row matching docs/design/System demo · dark.png */}
      <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
        <div className="max-w-2xl">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">
            Live concurrency test
          </p>
          <DotHeading as="h1" className="mt-2 text-4xl leading-[1.02] sm:text-6xl">
            {size.toLocaleString('en-US')} USERS.
            <br />
            ONE SEAT.
          </DotHeading>
          <p className="mt-4 max-w-xl text-sm leading-relaxed text-muted">
            Fire {size.toLocaleString('en-US')} booking requests at seat E7 at the same instant. A
            Redis lock, a database unique index and row locks make sure exactly one person gets it.
          </p>
        </div>

        <div className="flex flex-col items-start gap-3 sm:items-end">
          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-label="Number of concurrent users"
              className="inline-flex items-center rounded-full border border-line bg-surface p-1"
            >
              {SIZES.map((s) => {
                const selected = size === s;
                return (
                  <button
                    key={s}
                    type="button"
                    disabled={running}
                    aria-pressed={selected}
                    onClick={() => handleSizeChange(s)}
                    className={[
                      'min-h-11 cursor-pointer rounded-full px-4 text-sm font-semibold transition disabled:cursor-not-allowed',
                      selected ? 'bg-btn text-btn-ink' : 'text-muted hover:text-text',
                    ].join(' ')}
                  >
                    {s.toLocaleString('en-US')}
                  </button>
                );
              })}
            </div>

            <Button
              variant="accent"
              size="lg"
              disabled={running}
              onClick={() => void handleRun()}
              className="whitespace-nowrap"
            >
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
              {running ? 'Running…' : 'Run test'}
            </Button>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-xs text-muted">
            <input
              type="checkbox"
              checked={redisOff}
              disabled={running}
              onChange={(e) => setRedisOff(e.target.checked)}
              className="h-4 w-4 accent-[#3ddc84]"
            />
            <span>
              <strong className="text-text">Turn Redis off for this run</strong> — let Postgres
              alone prevent double booking
            </span>
          </label>
        </div>
      </div>

      {busyMessage ? (
        <div
          role="status"
          className="rounded-[16px] border border-amber/50 bg-amber/10 px-4 py-3 text-xs font-medium text-amber-ink"
        >
          {busyMessage}
        </div>
      ) : null}

      {/* 4 KPI Stat tiles */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card radius="md" className="p-4 sm:p-5">
          <div className="text-xs text-muted">Got the seat</div>
          <div
            data-testid="demo-success-count"
            className="font-dot mt-2 text-3xl font-black text-green sm:text-5xl"
          >
            {displaySuccess}
          </div>
        </Card>

        <Card radius="md" className="p-4 sm:p-5">
          <div className="text-xs text-muted">Rejected (409)</div>
          <div
            data-testid="demo-conflict-count"
            className="font-dot mt-2 text-3xl font-black text-red sm:text-5xl"
          >
            {displayConflicts}
          </div>
        </Card>

        <Card radius="md" className="p-4 sm:p-5">
          <div className="text-xs text-muted">Double bookings</div>
          <div
            data-testid="demo-double-count"
            className="font-dot mt-2 text-3xl font-black text-text sm:text-5xl"
          >
            {displayDouble}
          </div>
        </Card>

        <Card radius="md" className="p-4 sm:p-5">
          <div className="text-xs text-muted">p95 latency</div>
          <div
            data-testid="demo-p95"
            className="font-dot mt-2 whitespace-nowrap text-2xl font-black text-text sm:text-5xl"
          >
            {displayP95}
          </div>
        </Card>
      </div>

      {/* RaceGrid + Request log terminal */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Card radius="lg" className="flex min-w-0 flex-col gap-4 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="text-muted">Each dot is one request</span>
            <div className="flex flex-wrap items-center gap-4 text-muted">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-green" aria-hidden="true" />
                201 got the seat
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-red" aria-hidden="true" />
                409 seat taken
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-surface-2" aria-hidden="true" />
                waiting
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <RaceGrid
              states={dotStates}
              columns={gridColumnsForSize(dotStates.length)}
              ariaLabel={`Concurrent booking race grid for ${dotStates.length} requests`}
            />
          </div>
        </Card>

        <Card
          radius="lg"
          className="flex min-w-0 flex-col gap-3 bg-surface p-5 font-mono text-xs leading-relaxed sm:p-6"
        >
          <div className="flex items-center gap-2 text-muted">
            <span
              className={`h-2 w-2 rounded-full ${running ? 'cb-animate-blink bg-green' : 'bg-green'}`}
              aria-hidden="true"
            />
            <span>request log</span>
          </div>

          <div data-testid="demo-terminal" className="flex flex-col gap-1.5 break-words">
            <p className="text-muted">
              $ demo race --n {dotStates.length} --mode {activeMode}
            </p>
            <p className="text-text">POST /bookings/hold seat=E7 × {dotStates.length}</p>
            <p className="text-muted">
              {activeMode === 'redis-off'
                ? 'redis bypassed (x-cb-demo-redis-off: 1) — DB decides'
                : 'redis Lua lock seat:demo:E7 NX PX 300000'}
            </p>

            {displaySuccess > 0 ? (
              <p className="text-green">
                → 201 CREATED
                {liveCounts.winnerIndex !== null ? ` req #${liveCounts.winnerIndex}` : ''}
                {liveCounts.winnerServedBy ? ` (served by ${liveCounts.winnerServedBy})` : ''}
                {summary?.winnerCode ? ` booking ${summary.winnerCode}` : ''}
              </p>
            ) : null}

            {displayConflicts > 0 ? (
              <p className="text-red">→ 409 SEAT_TAKEN × {displayConflicts}</p>
            ) : null}

            {servedSplit.length > 0 ? (
              <p className="text-muted">
                served by: {servedSplit.map(([k, v]) => `${k}=${v}`).join(' ')}
              </p>
            ) : null}

            {summary ? (
              <>
                <p className="text-muted">
                  p50 {summary.p50}ms · p95 {summary.p95}ms · p99 {summary.p99}ms · total{' '}
                  {summary.durationMs}ms
                </p>
                <p className="text-muted">active rows for E7: {summary.activeRowsForSeat}</p>
                <p className="text-green">
                  {summary.activeRowsForSeat === 1
                    ? '✓ exactly one booking for E7'
                    : `✗ unexpected active rows: ${summary.activeRowsForSeat}`}
                </p>
              </>
            ) : runId ? (
              <p className="text-muted">streaming results…</p>
            ) : (
              <p className="text-muted">Press Run test to fire {size} real requests.</p>
            )}
          </div>
        </Card>
      </div>

      {/* How it works (3 layers) */}
      <section className="grid grid-cols-1 gap-4 pt-2 md:grid-cols-3">
        <Card radius="md" className="p-5">
          <div className="font-mono text-[11px] uppercase tracking-wider text-cyan">Layer 1</div>
          <h2 className="mt-1 text-sm font-semibold text-text">Redis atomic Lua lock</h2>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Checks and acquires seat keys in one round-trip with the exact hold TTL. Losers fail
            fast with 409 without touching Postgres.
          </p>
        </Card>

        <Card radius="md" className="p-5">
          <div className="font-mono text-[11px] uppercase tracking-wider text-amber-ink">
            Layer 2
          </div>
          <h2 className="mt-1 text-sm font-semibold text-text">Partial unique index</h2>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Even with Redis completely off, <code>uq_active_seat(show_id, seat_code)</code> WHERE{' '}
            <code>active</code> lets Postgres accept strictly one winner.
          </p>
        </Card>

        <Card radius="md" className="p-5">
          <div className="font-mono text-[11px] uppercase tracking-wider text-green">Layer 3</div>
          <h2 className="mt-1 text-sm font-semibold text-text">Sorted row locks</h2>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Multi-seat holds lock seat codes ascending inside short transactions so concurrent
            requests never deadlock.
          </p>
        </Card>
      </section>

      {repoUrl ? (
        <div className="flex flex-wrap gap-4 text-xs text-muted">
          <a
            href={`${repoUrl}/blob/main/docs/adr/0006-redis-seat-locks-and-lua.md`}
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-text"
          >
            ADR 0006: Redis seat locks
          </a>
          <a
            href={`${repoUrl}/blob/main/docs/adr/0014-live-race-demo-harness.md`}
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-text"
          >
            ADR 0014: Live race demo harness
          </a>
        </div>
      ) : null}
    </main>
  );
}
