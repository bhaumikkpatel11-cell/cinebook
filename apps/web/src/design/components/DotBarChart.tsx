import { useEffect, useMemo, useRef, useState } from 'react';

export interface DotBarChartDatum {
  label: string;
  value: number;
}

export interface DotBarChartProps {
  data: DotBarChartDatum[];
  maxDots?: number;
  ariaLabel?: string;
}

function readToken(style: CSSStyleDeclaration, name: string, fallback: string): string {
  return style.getPropertyValue(name).trim() || fallback;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
  ctx.fill();
}

export function DotBarChart({ data, maxDots = 12, ariaLabel = 'Bar chart' }: DotBarChartProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [themeVersion, setThemeVersion] = useState(0);

  const summary = useMemo(() => data.map((d) => `${d.label}: ${d.value}`).join(', '), [data]);

  const dotH = 10;
  const dotGap = 3;
  const labelHeight = 18;
  const chartHeight = maxDots * dotH + Math.max(0, maxDots - 1) * dotGap + labelHeight;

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

  const effectiveWidth = containerWidth > 0 ? containerWidth : Math.max(320, data.length * 18);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    canvas.width = Math.max(1, Math.round(effectiveWidth * dpr));
    canvas.height = Math.max(1, Math.round(chartHeight * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, effectiveWidth, chartHeight);

    if (data.length === 0) return;

    const style = getComputedStyle(document.documentElement);
    const colorIdle = readToken(style, '--cb-surface-2', '#1e2125');
    const colorCyan = readToken(style, '--cb-cyan', '#5ee6f2');
    const colorAmber = readToken(style, '--cb-amber', '#f5b940');
    const colorRed = readToken(style, '--cb-red', '#ff7a6b');
    const colorMuted = readToken(style, '--cb-muted', '#a1a7ae');

    const maxVal = Math.max(1, ...data.map((d) => d.value));
    const colGap = data.length > 20 ? 4 : 8;
    const rawColWidth = (effectiveWidth - colGap * (data.length - 1)) / data.length;
    const dotW = Math.max(3, Math.min(16, rawColWidth));
    const totalUsedW = data.length * dotW + (data.length - 1) * colGap;
    const offsetX = data.length > 20 ? Math.max(0, (effectiveWidth - totalUsedW) / 2) : 0;
    const stepX =
      data.length > 20 ? (effectiveWidth - dotW) / Math.max(1, data.length - 1) : dotW + colGap;

    const dotsAreaHeight = maxDots * dotH + Math.max(0, maxDots - 1) * dotGap;
    const labelStep = stepX >= 22 ? 1 : stepX >= 14 ? 2 : 4;

    ctx.font = '10px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (let colIdx = 0; colIdx < data.length; colIdx += 1) {
      const datum = data[colIdx]!;
      const x = offsetX + colIdx * stepX;
      const activeCount =
        datum.value > 0 ? Math.max(1, Math.round((datum.value / maxVal) * maxDots)) : 0;

      for (let idx = 0; idx < maxDots; idx += 1) {
        const y = dotsAreaHeight - (idx + 1) * dotH - idx * dotGap;
        const active = idx < activeCount;
        const level = (idx + 1) / maxDots;
        ctx.fillStyle = !active
          ? colorIdle
          : level > 0.78
            ? colorRed
            : level > 0.45
              ? colorAmber
              : colorCyan;
        drawRoundedRect(ctx, x, y, dotW, dotH, dotH / 2);
      }

      const isEdge = colIdx === 0 || colIdx === data.length - 1;
      const isPeak = datum.value > 0 && datum.value === maxVal;
      if (isEdge || isPeak || colIdx % labelStep === 0) {
        ctx.fillStyle = colorMuted;
        ctx.fillText(datum.label, x + dotW / 2, chartHeight - 1);
      }
    }
  }, [data, maxDots, chartHeight, effectiveWidth, themeVersion]);

  return (
    <div
      ref={wrapperRef}
      role="img"
      aria-label={`${ariaLabel}. ${summary}`}
      className="w-full overflow-hidden"
      style={{ height: `${chartHeight}px` }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="block w-full"
        style={{ width: '100%', height: `${chartHeight}px` }}
      />
    </div>
  );
}
