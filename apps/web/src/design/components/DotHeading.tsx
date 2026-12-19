import type { HTMLAttributes, ReactNode } from 'react';

export interface DotHeadingProps extends HTMLAttributes<HTMLHeadingElement> {
  as?: 'h1' | 'h2' | 'h3';
  children: ReactNode;
}

export function DotHeading({ as = 'h2', className = '', children, ...rest }: DotHeadingProps) {
  const Tag = as;
  return (
    <Tag
      className={[
        'font-dot font-black uppercase tracking-tight text-text leading-[0.98]',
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
