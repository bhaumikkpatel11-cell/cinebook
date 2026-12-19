import {
  cloneElement,
  isValidElement,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';

export type ButtonVariant = 'primary' | 'accent' | 'ghost' | 'outline';
export type ButtonSize = 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  asChild?: boolean;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-btn text-btn-ink hover:opacity-90 border border-transparent',
  accent: 'bg-green text-green-ink hover:brightness-105 border border-transparent',
  ghost: 'bg-transparent text-text hover:bg-surface-2 border border-transparent',
  outline: 'bg-surface text-text hover:bg-surface-2 border border-line-strong',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  md: 'min-h-11 px-5 text-sm',
  lg: 'min-h-[52px] px-7 text-[15px]',
};

export function buttonClasses(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  className = '',
): string {
  return [
    'inline-flex items-center justify-center gap-2 rounded-full font-semibold transition',
    'cursor-pointer select-none disabled:cursor-not-allowed disabled:opacity-50',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    className,
  ]
    .filter(Boolean)
    .join(' ');
}

export function Button({
  variant = 'primary',
  size = 'md',
  asChild = false,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const cls = buttonClasses(variant, size, className);

  if (asChild && isValidElement(children)) {
    const child = children as ReactElement<{ className?: string }>;
    return cloneElement(child, {
      className: [cls, child.props.className].filter(Boolean).join(' '),
    });
  }

  return (
    <button type={type} className={cls} {...rest}>
      {children}
    </button>
  );
}
