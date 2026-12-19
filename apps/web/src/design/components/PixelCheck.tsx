// 9x9 circular pixel checkmark matching docs/design/Ticket & my bookings.
const GRID: number[][] = [
  [0, 0, 1, 1, 1, 1, 1, 0, 0],
  [0, 1, 1, 1, 1, 1, 1, 1, 0],
  [1, 1, 1, 1, 1, 1, 0, 1, 1],
  [1, 1, 1, 1, 1, 0, 1, 1, 1],
  [1, 0, 1, 1, 0, 1, 1, 1, 1],
  [1, 1, 0, 0, 1, 1, 1, 1, 1],
  [1, 1, 1, 0, 1, 1, 1, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 1, 0],
  [0, 0, 1, 1, 1, 1, 1, 0, 0],
];

export function PixelCheck({ className = '' }: { className?: string }) {
  return (
    <div
      role="img"
      aria-label="Success checkmark"
      className={['cb-animate-pop inline-grid grid-cols-9 gap-[3px]', className]
        .filter(Boolean)
        .join(' ')}
    >
      {GRID.flatMap((row, rIdx) =>
        row.map((cell, cIdx) => {
          const isCheck =
            (rIdx === 2 && cIdx === 6) ||
            (rIdx === 3 && cIdx === 5) ||
            (rIdx === 4 && (cIdx === 1 || cIdx === 4)) ||
            (rIdx === 5 && (cIdx === 2 || cIdx === 3)) ||
            (rIdx === 6 && cIdx === 3);

          return (
            <span
              key={`${rIdx}-${cIdx}`}
              className="h-[6px] w-[6px] rounded-[1.5px]"
              style={{
                backgroundColor: isCheck
                  ? 'var(--cb-green)'
                  : cell === 1
                    ? 'var(--cb-surface-2)'
                    : 'transparent',
                boxShadow: isCheck ? '0 0 8px rgba(61, 220, 132, 0.45)' : undefined,
              }}
            />
          );
        }),
      )}
    </div>
  );
}
