// 9x9 solid green dot circle with the check mark cut out (transparent).
export const PIXEL_CHECK_MAP: readonly string[] = [
  '..#####..',
  '.#######.',
  '#########',
  '#######.#',
  '#.####..#',
  '#..##..##',
  '##....###',
  '.###.####',
  '..#####..',
];

export interface PixelCheckProps {
  size?: number;
  ariaLabel?: string;
  className?: string;
}

const BASE_GRID_PX = 9 * 6 + 8 * 2; // 70px (6px dots, 2px gap)

export function PixelCheck({
  size = BASE_GRID_PX,
  ariaLabel = 'Booking confirmed',
  className = '',
}: PixelCheckProps) {
  const scale = size / BASE_GRID_PX;
  const dotPx = 6 * scale;
  const gapPx = 2 * scale;
  const radiusPx = 1 * scale;

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      className={['cb-animate-pop inline-grid grid-cols-9', className].filter(Boolean).join(' ')}
      style={{ gap: `${gapPx}px` }}
    >
      {PIXEL_CHECK_MAP.flatMap((row, rIdx) =>
        row.split('').map((cell, cIdx) => {
          const filled = cell === '#';
          return (
            <span
              key={`${rIdx}-${cIdx}`}
              data-dot={filled ? 'green' : 'empty'}
              style={{
                width: `${dotPx}px`,
                height: `${dotPx}px`,
                borderRadius: `${radiusPx}px`,
                backgroundColor: filled ? 'var(--cb-green)' : 'transparent',
              }}
            />
          );
        }),
      )}
    </div>
  );
}
