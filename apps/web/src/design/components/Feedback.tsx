import type { ReactNode } from 'react';
import { Button } from './Button';

export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={['animate-pulse rounded-[16px] bg-surface-2', className].filter(Boolean).join(' ')}
    />
  );
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-muted">
      <span className="inline-flex gap-1" aria-hidden="true">
        <span className="h-2 w-2 rounded-full bg-cyan cb-animate-blink" />
        <span
          className="h-2 w-2 rounded-full bg-cyan cb-animate-blink"
          style={{ animationDelay: '200ms' }}
        />
        <span
          className="h-2 w-2 rounded-full bg-cyan cb-animate-blink"
          style={{ animationDelay: '400ms' }}
        />
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[24px] border border-dashed border-line-strong bg-surface/60 px-6 py-14 text-center">
      <p className="font-dot text-2xl font-black uppercase text-text">{title}</p>
      <p className="mt-2 max-w-md text-sm text-muted">{description}</p>
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  requestId,
  onRetry,
}: {
  title?: string;
  message: string;
  requestId?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center rounded-[24px] border border-red/40 bg-surface px-6 py-12 text-center"
    >
      <p className="font-dot text-2xl font-black uppercase text-red">{title}</p>
      <p className="mt-2 max-w-md text-sm text-text">{message}</p>
      {requestId ? (
        <p className="mt-2 font-mono text-xs text-muted">Request ID: {requestId}</p>
      ) : null}
      {onRetry ? (
        <div className="mt-6">
          <Button variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
