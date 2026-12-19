import { useState } from 'react';
import { Star } from 'lucide-react';
import { pickPosterColorVar } from '@/lib/hash';

export interface DotPosterProps {
  movieId: string;
  title: string;
  posterUrl?: string | null;
  rating?: number | null;
  className?: string;
  compact?: boolean;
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
  const dotColor = pickPosterColorVar(movieId);
  const showImage = Boolean(posterUrl) && !imgError;

  return (
    <div
      className={[
        'relative overflow-hidden rounded-[22px] border border-line bg-surface',
        compact ? 'aspect-[2/3]' : 'aspect-[2/3] sm:aspect-[3/4]',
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
        <div className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full border border-line bg-bg/85 px-2 py-0.5 text-[11px] font-semibold text-text backdrop-blur-sm sm:left-3 sm:top-3 sm:px-2.5 sm:py-1 sm:text-xs">
          <Star className="h-2.5 w-2.5 fill-current sm:h-3 sm:w-3" aria-hidden="true" />
          <span>{rating.toFixed(1)}</span>
        </div>
      ) : null}

      {!compact ? (
        <div
          className="absolute inset-x-0 bottom-0 px-3 py-2.5 backdrop-blur-xs sm:px-4 sm:py-3.5"
          style={{ backgroundColor: 'var(--cb-poster-plate)' }}
        >
          <p className="font-dot text-[clamp(0.82rem,2.6vw,1.1rem)] font-black uppercase leading-[1.08] text-text line-clamp-2">
            {title}
          </p>
        </div>
      ) : null}
    </div>
  );
}
