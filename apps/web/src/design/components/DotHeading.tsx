import type { HTMLAttributes, ReactNode } from 'react';

export type DotHeadingTone = 'default' | 'red' | 'green' | 'muted';

export interface DotHeadingProps extends HTMLAttributes<HTMLHeadingElement> {
  as?: 'h1' | 'h2' | 'h3';
  tone?: DotHeadingTone;
  children: ReactNode;
}

const TONE_CLASS: Record<DotHeadingTone, string> = {
  default: 'text-text',
  red: 'text-red',
  green: 'text-green',
  muted: 'text-muted',
};

export function DotHeading({
  as = 'h2',
  tone = 'default',
  className = '',
  children,
  ...rest
}: DotHeadingProps) {
  const Tag = as;
  return (
    <Tag
      className={[
        'font-dot font-black uppercase tracking-tight leading-[0.98]',
        TONE_CLASS[tone],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </Tag>
  );
}
