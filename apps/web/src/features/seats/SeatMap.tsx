import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PricedTier, ScreenLayout } from '@cinebook/contracts/catalog';
import { motion } from 'motion/react';
import { Seat, SeatLegend, type SeatState } from '@/design/components';
import { formatRupees } from '@/lib/format';

export interface SeatMapProps {
  layout: Omit<ScreenLayout, 'aisleAfter' | 'blocked'> & {
    aisleAfter?: number[];
    blocked?: string[];
  };
  tiers: PricedTier[];
  bookedSet: ReadonlySet<string>;
  heldSet: ReadonlySet<string>;
  selectedSet: ReadonlySet<string>;
  shakingSet?: ReadonlySet<string>;
  fadingSet?: ReadonlySet<string>;
  onToggleSeat: (code: string) => void;
  /** Optional render counter hook for performance tests. */
  onSeatRender?: (code: string) => void;
}

interface SeatCellProps {
  code: string;
  pricePaise: number;
  state: SeatState;
  tabIndex: number;
  shaking: boolean;
  fading: boolean;
  onToggle: (code: string) => void;
  onFocusCode: (code: string) => void;
  onKeyDownCell: (code: string, key: string, e: React.KeyboardEvent) => void;
  registerRef: (code: string, el: HTMLDivElement | null) => void;
  onSeatRender?: (code: string) => void;
}

const SeatCell = memo(function SeatCell({
  code,
  pricePaise,
  state,
  tabIndex,
  shaking,
  fading,
  onToggle,
  onFocusCode,
  onKeyDownCell,
  registerRef,
  onSeatRender,
}: SeatCellProps) {
  onSeatRender?.(code);

  const handleToggle = useCallback(() => {
    onToggle(code);
  }, [onToggle, code]);

  const handleRef = useCallback(
    (el: HTMLDivElement | null) => {
      registerRef(code, el);
    },
    [registerRef, code],
  );

  if (state === 'blocked') {
    return (
      <span
        aria-hidden="true"
        data-seat-blocked={code}
        className="inline-block h-[28px] w-[30px] shrink-0"
      />
    );
  }

  const wrapperClass = [
    'inline-flex rounded-[11px_11px_8px_8px] transition-opacity duration-500 ease-out focus-visible:outline-2 focus-visible:outline-cyan focus-visible:outline-offset-2',
    fading ? 'opacity-65' : 'opacity-100',
  ].join(' ');

  const seatNode = (
    <Seat code={code} pricePaise={pricePaise} state={state} onToggle={handleToggle} />
  );

  const inner = (
    /* Keep inner button out of sequential tab order so roving tabindex lives on gridcell */
    <div className="pointer-events-auto [&>button]:pointer-events-auto" tabIndex={-1}>
      {seatNode}
    </div>
  );

  // Mount Motion only while shaking on a 409 conflict (keeps 216+ idle gridcells lightweight).
  if (shaking) {
    return (
      <motion.div
        ref={handleRef}
        data-seat-cell={code}
        role="gridcell"
        tabIndex={tabIndex}
        aria-label={`Seat ${code}, ${formatRupees(pricePaise)}, ${state}`}
        onFocus={() => onFocusCode(code)}
        onKeyDown={(e) => onKeyDownCell(code, e.key, e)}
        animate={{ x: [0, -5, 5, -4, 4, 0] }}
        transition={{ duration: 0.3, ease: 'easeInOut' }}
        className={wrapperClass}
      >
        {inner}
      </motion.div>
    );
  }

  return (
    <div
      ref={handleRef}
      data-seat-cell={code}
      role="gridcell"
      tabIndex={tabIndex}
      aria-label={`Seat ${code}, ${formatRupees(pricePaise)}, ${state}`}
      onFocus={() => onFocusCode(code)}
      onKeyDown={(e) => onKeyDownCell(code, e.key, e)}
      className={wrapperClass}
    >
      {inner}
    </div>
  );
});

const EMPTY_SET: ReadonlySet<string> = new Set();

export function SeatMap({
  layout,
  tiers,
  bookedSet,
  heldSet,
  selectedSet,
  shakingSet = EMPTY_SET,
  fadingSet = EMPTY_SET,
  onToggleSeat,
  onSeatRender,
}: SeatMapProps) {
  const blockedSet = useMemo(
    () => new Set((layout.blocked ?? []).map((s) => s.toUpperCase())),
    [layout.blocked],
  );

  const aisleSet = useMemo(() => new Set(layout.aisleAfter ?? []), [layout.aisleAfter]);

  const tierByRow = useMemo(() => {
    const map = new Map<string, { name: string; pricePaise: number }>();
    for (const tier of tiers) {
      for (const r of tier.rows) {
        map.set(r, { name: tier.name, pricePaise: tier.pricePaise });
      }
    }
    return map;
  }, [tiers]);

  const navRows = useMemo(() => {
    return layout.rows.map((row) => {
      const codes: string[] = [];
      for (let num = 1; num <= layout.seatsPerRow; num++) {
        const code = `${row}${num}`;
        if (!blockedSet.has(code)) {
          codes.push(code);
        }
      }
      return { row, codes };
    });
  }, [layout.rows, layout.seatsPerRow, blockedSet]);

  const firstFocusable = useMemo(() => {
    for (const r of navRows) {
      if (r.codes.length > 0) return r.codes[0]!;
    }
    return '';
  }, [navRows]);

  const [focusedCode, setFocusedCode] = useState<string>(firstFocusable);
  const refsMap = useRef<Map<string, HTMLDivElement>>(new Map());
  const navRowsRef = useRef(navRows);
  navRowsRef.current = navRows;
  const bookedRef = useRef(bookedSet);
  bookedRef.current = bookedSet;
  const heldRef = useRef(heldSet);
  heldRef.current = heldSet;
  const onToggleRef = useRef(onToggleSeat);
  onToggleRef.current = onToggleSeat;

  // Strip inner button focusability cleanly without changing Seat.tsx (Phase 04 file).
  const registerRef = useCallback((code: string, el: HTMLDivElement | null) => {
    if (el) {
      const innerBtn = el.querySelector('button');
      if (innerBtn) {
        innerBtn.setAttribute('tabindex', '-1');
      }
      refsMap.current.set(code, el);
    } else {
      refsMap.current.delete(code);
    }
  }, []);

  useEffect(() => {
    if (firstFocusable && !refsMap.current.has(focusedCode)) {
      setFocusedCode(firstFocusable);
    }
  }, [firstFocusable, focusedCode]);

  const focusSeat = useCallback((code: string) => {
    setFocusedCode(code);
    refsMap.current.get(code)?.focus();
  }, []);

  const handleToggleStable = useCallback((code: string) => {
    onToggleRef.current(code);
  }, []);

  const handleFocusCode = useCallback((code: string) => {
    setFocusedCode(code);
  }, []);

  const handleKeyDownCell = useCallback(
    (code: string, key: string, e: React.KeyboardEvent) => {
      const rows = navRowsRef.current;
      let rowIdx = -1;
      let colIdx = -1;
      for (let r = 0; r < rows.length; r++) {
        const c = rows[r]!.codes.indexOf(code);
        if (c !== -1) {
          rowIdx = r;
          colIdx = c;
          break;
        }
      }
      if (rowIdx === -1) return;
      const curRow = rows[rowIdx]!;

      if (key === 'ArrowRight') {
        e.preventDefault();
        const next = curRow.codes[colIdx + 1];
        if (next) focusSeat(next);
      } else if (key === 'ArrowLeft') {
        e.preventDefault();
        const prev = curRow.codes[colIdx - 1];
        if (prev) focusSeat(prev);
      } else if (key === 'ArrowDown' || key === 'ArrowUp') {
        e.preventDefault();
        const curSeatNum = Number(code.slice(curRow.row.length));
        const step = key === 'ArrowDown' ? 1 : -1;
        for (let r = rowIdx + step; r >= 0 && r < rows.length; r += step) {
          const targetRow = rows[r]!;
          if (targetRow.codes.length === 0) continue;
          const exact = `${targetRow.row}${curSeatNum}`;
          if (targetRow.codes.includes(exact)) {
            focusSeat(exact);
          } else {
            // Fall back to the nearest unblocked seat in that row.
            let nearest = targetRow.codes[0]!;
            let bestDist = Infinity;
            for (const candidate of targetRow.codes) {
              const dist = Math.abs(Number(candidate.slice(targetRow.row.length)) - curSeatNum);
              if (dist < bestDist) {
                bestDist = dist;
                nearest = candidate;
              }
            }
            focusSeat(nearest);
          }
          break;
        }
      } else if (key === 'Home') {
        e.preventDefault();
        const first = curRow.codes[0];
        if (first) focusSeat(first);
      } else if (key === 'End') {
        e.preventDefault();
        const last = curRow.codes[curRow.codes.length - 1];
        if (last) focusSeat(last);
      } else if (key === ' ' || key === 'Enter') {
        e.preventDefault();
        if (!bookedRef.current.has(code) && !heldRef.current.has(code)) {
          onToggleRef.current(code);
        }
      }
    },
    [focusSeat],
  );

  // Curved cyan dotted screen arc (matches docs/design/Seat selection · dark.png).
  const screenDots = useMemo(() => {
    const count = 56;
    return Array.from({ length: count }, (_, i) => {
      const t = i / (count - 1); // 0..1
      const x = 16 + t * 568;
      const y = 26 - Math.sin(t * Math.PI) * 18;
      const r = 1.4 + Math.sin(t * Math.PI) * 1.1;
      const opacity = 0.35 + Math.sin(t * Math.PI) * 0.65;
      return { x, y, r, opacity };
    });
  }, []);

  let prevTierName = '';

  return (
    <div className="flex min-w-0 flex-col gap-6 rounded-[28px] border border-line bg-surface p-4 sm:p-7">
      {/* Curved dotted screen arc */}
      <div className="flex flex-col items-center gap-2 pt-1">
        <svg
          viewBox="0 0 600 32"
          className="h-7 w-full max-w-[540px]"
          aria-hidden="true"
          style={{ filter: 'drop-shadow(0 0 8px rgba(94, 230, 242, 0.35))' }}
        >
          {screenDots.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r={d.r} fill="var(--cb-cyan)" opacity={d.opacity} />
          ))}
        </svg>
        <p className="font-mono text-[11px] uppercase tracking-[0.42em] text-muted">SCREEN</p>
      </div>

      {/* Horizontally scrollable seat grid with sticky row labels on phones */}
      <div className="overflow-x-auto pb-2">
        <div
          role="grid"
          aria-label="Cinema seat map"
          className="mx-auto flex w-fit flex-col gap-1.5"
        >
          {layout.rows.map((row) => {
            const tier = tierByRow.get(row) ?? { name: 'STANDARD', pricePaise: 20000 };
            const showTierHeader = tier.name !== prevTierName;
            prevTierName = tier.name;

            return (
              <div key={row} className="flex flex-col gap-1.5">
                {showTierHeader ? (
                  <div className="mt-3 flex items-center justify-between border-b border-line pb-1 pl-8 pr-1 first:mt-0">
                    <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-muted">
                      {tier.name}
                    </span>
                    <span className="font-mono text-[11px] text-muted">
                      {formatRupees(tier.pricePaise)}
                    </span>
                  </div>
                ) : null}

                <div role="row" className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="sticky left-0 z-10 inline-flex w-7 shrink-0 items-center justify-center bg-surface font-mono text-[11px] text-muted"
                  >
                    {row}
                  </span>

                  {Array.from({ length: layout.seatsPerRow }, (_, idx) => {
                    const seatNum = idx + 1;
                    const code = `${row}${seatNum}`;
                    const state: SeatState = blockedSet.has(code)
                      ? 'blocked'
                      : bookedSet.has(code)
                        ? 'sold'
                        : heldSet.has(code)
                          ? 'held'
                          : selectedSet.has(code)
                            ? 'selected'
                            : 'available';

                    return (
                      <div key={code} className="flex items-center">
                        <SeatCell
                          code={code}
                          pricePaise={tier.pricePaise}
                          state={state}
                          tabIndex={code === focusedCode ? 0 : -1}
                          shaking={shakingSet.has(code)}
                          fading={fadingSet.has(code)}
                          onToggle={handleToggleStable}
                          onFocusCode={handleFocusCode}
                          onKeyDownCell={handleKeyDownCell}
                          registerRef={registerRef}
                          onSeatRender={onSeatRender}
                        />
                        {aisleSet.has(seatNum) ? (
                          <span aria-hidden="true" className="inline-block w-5 shrink-0 sm:w-7" />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <SeatLegend />
    </div>
  );
}
