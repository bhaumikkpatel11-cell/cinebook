import { useMemo } from 'react';
import QRCode from 'qrcode';

export interface DotQRProps {
  value: string;
  size?: number;
  className?: string;
}

function isInFinder(row: number, col: number, count: number): boolean {
  const inTopLeft = row < 7 && col < 7;
  const inTopRight = row < 7 && col >= count - 7;
  const inBottomLeft = row >= count - 7 && col < 7;
  return inTopLeft || inTopRight || inBottomLeft;
}

export function DotQR({ value, size = 196, className = '' }: DotQRProps) {
  const qr = useMemo(() => {
    const created = QRCode.create(value, { errorCorrectionLevel: 'M' });
    return created.modules;
  }, [value]);

  const count = qr.size;
  const quiet = 3;
  const viewSize = count + quiet * 2;

  const finders: Array<[number, number]> = [
    [0, 0],
    [count - 7, 0],
    [0, count - 7],
  ];

  const dots: Array<{ key: string; cx: number; cy: number }> = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (isInFinder(r, c, count)) continue;
      if (qr.get(r, c)) {
        dots.push({
          key: `${r}-${c}`,
          cx: c + quiet + 0.5,
          cy: r + quiet + 0.5,
        });
      }
    }
  }

  return (
    <div
      className={['inline-block rounded-[18px] bg-white p-2 shadow-sm', className]
        .filter(Boolean)
        .join(' ')}
    >
      <svg
        role="img"
        aria-label={`QR code for ${value}`}
        width={size}
        height={size}
        viewBox={`0 0 ${viewSize} ${viewSize}`}
        xmlns="http://www.w3.org/2000/svg"
      >
        <rect width={viewSize} height={viewSize} fill="#FFFFFF" />
        {/* Solid rounded finder squares keep the QR reliably scannable. */}
        {finders.map(([fx, fy]) => (
          <g key={`${fx}-${fy}`} transform={`translate(${fx + quiet}, ${fy + quiet})`}>
            <rect x="0" y="0" width="7" height="7" rx="1.2" fill="#0B0C0E" />
            <rect x="1" y="1" width="5" height="5" rx="0.7" fill="#FFFFFF" />
            <rect x="2" y="2" width="3" height="3" rx="0.5" fill="#0B0C0E" />
          </g>
        ))}
        {/* Data modules drawn as dots. */}
        {dots.map((d) => (
          <circle key={d.key} data-qr-dot="true" cx={d.cx} cy={d.cy} r="0.44" fill="#0B0C0E" />
        ))}
      </svg>
    </div>
  );
}
