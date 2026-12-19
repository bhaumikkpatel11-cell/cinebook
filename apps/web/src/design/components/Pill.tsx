import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';

export interface PillProps extends HTMLAttributes<HTMLSpanElement> {
  children: ReactNode;
}

export function Pill({ className = '', children, ...rest }: PillProps) {
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-text',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </span>
  );
}

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  children: ReactNode;
}

export function Chip({
  selected = false,
  className = '',
  type = 'button',
  children,
  ...rest
}: ChipProps) {
  return (
    <button
      type={type}
      aria-pressed={selected}
      className={[
        'inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-medium transition cursor-pointer',
        selected
          ? 'border-transparent bg-btn text-btn-ink'
          : 'border-line bg-surface text-text hover:bg-surface-2',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </button>
  );
}
