export interface DotBarChartDatum {
  label: string;
  value: number;
}

export interface DotBarChartProps {
  data: DotBarChartDatum[];
  maxDots?: number;
  ariaLabel?: string;
}

export function DotBarChart({ data, maxDots = 12, ariaLabel = 'Bar chart' }: DotBarChartProps) {
  const maxVal = Math.max(1, ...data.map((d) => d.value));
  const summary = data.map((d) => `${d.label}: ${d.value}`).join(', ');

  return (
    <div
      role="img"
      aria-label={`${ariaLabel}. ${summary}`}
      className="flex items-end gap-3 overflow-x-auto pb-2"
    >
      {data.map((datum) => {
        const ratio = datum.value / maxVal;
        const activeCount = Math.max(0, Math.round(ratio * maxDots));
        return (
          <div key={datum.label} className="flex flex-col items-center gap-1.5">
            <div className="flex flex-col-reverse gap-[3px]">
              {Array.from({ length: maxDots }, (_, idx) => {
                const active = idx < activeCount;
                const level = (idx + 1) / maxDots;
                const color = !active
                  ? 'var(--cb-surface-2)'
                  : level > 0.78
                    ? 'var(--cb-red)'
                    : level > 0.45
                      ? 'var(--cb-amber)'
                      : 'var(--cb-cyan)';
                return (
                  <span
                    key={idx}
                    className="h-2.5 w-4 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                );
              })}
            </div>
            <span className="font-mono text-[10px] text-muted">{datum.label}</span>
          </div>
        );
      })}
    </div>
  );
}
