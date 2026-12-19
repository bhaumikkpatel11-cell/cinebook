import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { pickPosterPalette } from '@/lib/hash';

export interface DotPosterProps {
  movieId: string;
  title: string;
  posterUrl?: string | null;
  rating?: number | null;
  className?: string;
  compact?: boolean;
}

function useCurrentTheme(): 'dark' | 'light' {
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light'
      ? 'light'
      : 'dark',
  );

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  return theme;
}

export function DotPoster({
  movieId,
  title,
  posterUrl,
  rating,
  className = '',
  compact = false,
}: DotPosterProps) {
  const [imgError, setImgError] = useState(false);
  const theme = useCurrentTheme();
  const palette = pickPosterPalette(movieId);
  const dotColor = theme === 'light' ? palette.light : palette.dark;
  const showImage = Boolean(posterUrl) && !imgError;

  return (
    <div
      className={[
        'relative overflow-hidden rounded-[22px] border border-line bg-surface',
        compact ? 'aspect-[2/3]' : 'aspect-[3/4]',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {showImage ? (
        <img
          src={posterUrl!}
          alt={`${title} poster`}
          loading="lazy"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div
          aria-hidden="true"
          className="h-full w-full"
          style={{
            backgroundColor: 'var(--cb-surface)',
            backgroundImage: `radial-gradient(${dotColor} 1.6px, transparent 1.9px)`,
            backgroundSize: '9px 9px',
          }}
        />
      )}

      {rating !== null && rating !== undefined && !compact ? (
        <div className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full border border-line bg-bg/85 px-2.5 py-1 text-xs font-semibold text-text backdrop-blur-sm">
          <Star className="h-3 w-3 fill-current" aria-hidden="true" />
          <span>{rating.toFixed(1)}</span>
        </div>
      ) : null}

      {!compact ? (
        <div
          className="absolute inset-x-0 bottom-0 px-4 py-3.5 backdrop-blur-xs"
          style={{ backgroundColor: 'var(--cb-poster-plate)' }}
        >
          <p className="font-dot text-lg font-black uppercase leading-[1.08] text-text line-clamp-2">
            {title}
          </p>
        </div>
      ) : null}
    </div>
  );
}
