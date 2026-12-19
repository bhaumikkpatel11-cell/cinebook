import type { HTMLAttributes, ReactNode } from 'react';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  radius?: 'md' | 'lg';
  children: ReactNode;
}

export function Card({ radius = 'md', className = '', children, ...rest }: CardProps) {
  const radiusClass = radius === 'lg' ? 'rounded-[28px]' : 'rounded-[22px]';
  return (
    <div
      className={['border border-line bg-surface', radiusClass, className]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </div>
  );
}
