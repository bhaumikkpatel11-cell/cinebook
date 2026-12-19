import { useMemo } from 'react';
import { generateCinemaSeatAscii, generateFilmReelAscii } from '@/lib/ascii';

export interface AsciiArtProps {
  variant: 'reel' | 'seat';
  className?: string;
}

export function AsciiArt({ variant, className = '' }: AsciiArtProps) {
  const text = useMemo(
    () => (variant === 'reel' ? generateFilmReelAscii(43, 23) : generateCinemaSeatAscii(40, 22)),
    [variant],
  );

  return (
    <pre
      aria-hidden="true"
      className={[
        'cb-ascii-glow select-none font-mono text-[9px] leading-[1.05] sm:text-[10px]',
        variant === 'reel' ? 'cb-animate-spin origin-center' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {text}
    </pre>
  );
}
