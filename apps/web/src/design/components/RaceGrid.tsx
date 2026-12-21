import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { JELLY_KEYFRAMES, JELLY_TRANSITION } from '../motion';

export type RaceDotState = 'idle' | 'success' | 'rejected';

export interface RaceGridProps {
  states: RaceDotState[];
  columns?: number;
  ariaLabel?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function readToken(style: CSSStyleDeclaration, name: string, fallback: string): string {
  return style.getPropertyValue(name).trim() || fallback;
}

function computeGeometry(width: number, total: number, columns: number) {
  const safeCols = Math.max(1, columns);
  const rows = Math.max(1, Math.ceil(total / safeCols));
  const gap = 3;
  const cell = Math.max(2, (width - gap * (safeCols - 1)) / safeCols);
  const height = rows * cell + (rows - 1) * gap;
  return { safeCols, rows, gap, cell, height };
}

export function RaceGrid({
  states,
  columns = 50,
  ariaLabel = 'Concurrent booking race grid',
}: RaceGridProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [themeVersion, setThemeVersion] = useState(0);

  const { successCount, rejectedCount, winnerIndex } = useMemo(() => {
    let ok = 0;
    let rej = 0;
    let winner = -1;
    for (let i = 0; i < states.length; i += 1) {
      const s = states[i];
      if (s === 'success') {
        ok += 1;
        if (winner === -1) winner = i;
      } else if (s === 'rejected') {
        rej += 1;
      }
    }
    return { successCount: ok, rejectedCount: rej, winnerIndex: winner };
  }, [states]);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const update = (nextWidth: number) => {
      const rounded = Math.max(0, Math.round(nextWidth));
      setContainerWidth((prev) => (prev === rounded ? prev : rounded));
    };

    update(el.getBoundingClientRect().width);

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const mo = new MutationObserver(() => {
      setThemeVersion((v) => v + 1);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);

  const effectiveWidth = containerWidth > 0 ? containerWidth : Math.max(240, columns * 12);
  const { safeCols, gap, cell, height } = computeGeometry(effectiveWidth, states.length, columns);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    canvas.width = Math.max(1, Math.round(effectiveWidth * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, effectiveWidth, height);

    const style = getComputedStyle(document.documentElement);
    const colorIdle = readToken(style, '--cb-surface-2', '#1e2125');
    const colorSuccess = readToken(style, '--cb-green', '#3ddc84');
    const colorRejected = readToken(style, '--cb-red', '#ff7a6b');
    const radius = cell / 2;

    for (let i = 0; i < states.length; i += 1) {
      const state = states[i]!;
      if (i === winnerIndex) continue; // Winner dot renders in the single overlay element for jelly animation.
      const col = i % safeCols;
      const row = Math.floor(i / safeCols);
      const cx = col * (cell + gap) + radius;
      const cy = row * (cell + gap) + radius;
      ctx.fillStyle =
        state === 'success' ? colorSuccess : state === 'rejected' ? colorRejected : colorIdle;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [states, safeCols, gap, cell, height, effectiveWidth, themeVersion, winnerIndex]);

  const winnerPos =
    winnerIndex >= 0
      ? {
          left: (winnerIndex % safeCols) * (cell + gap),
          top: Math.floor(winnerIndex / safeCols) * (cell + gap),
        }
      : null;

  const reduced = prefersReducedMotion();
  const label = `${ariaLabel}: ${successCount} succeeded, ${rejectedCount} rejected, ${states.length - successCount - rejectedCount} pending`;

  return (
    <div
      ref={wrapperRef}
      role="img"
      aria-label={label}
      className="relative w-full overflow-hidden"
      style={{ height: `${Math.ceil(height)}px` }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="block h-full w-full"
        style={{ width: '100%', height: `${height}px` }}
      />
      {winnerPos ? (
        reduced ? (
          <span
            aria-hidden="true"
            data-testid="race-winner-dot"
            className="pointer-events-none absolute rounded-full bg-green"
            style={{
              left: `${winnerPos.left}px`,
              top: `${winnerPos.top}px`,
              width: `${cell}px`,
              height: `${cell}px`,
              boxShadow: '0 0 8px rgba(61, 220, 132, 0.8)',
            }}
          />
        ) : (
          <motion.span
            key={`winner-${winnerIndex}`}
            aria-hidden="true"
            data-testid="race-winner-dot"
            initial={{ scaleX: 1, scaleY: 1 }}
            animate={JELLY_KEYFRAMES}
            transition={JELLY_TRANSITION}
            className="pointer-events-none absolute rounded-full bg-green"
            style={{
              left: `${winnerPos.left}px`,
              top: `${winnerPos.top}px`,
              width: `${cell}px`,
              height: `${cell}px`,
              boxShadow: '0 0 8px rgba(61, 220, 132, 0.8)',
            }}
          />
        )
      ) : null}
    </div>
  );
}
