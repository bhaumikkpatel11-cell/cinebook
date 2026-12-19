import { useId, type InputHTMLAttributes, type ReactNode } from 'react';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
}

export function Input({ hasError = false, className = '', ...rest }: InputProps) {
  return (
    <input
      aria-invalid={hasError || undefined}
      className={[
        'min-h-11 w-full rounded-[14px] border bg-bg px-4 text-sm text-text placeholder:text-muted transition',
        hasError ? 'border-red focus-visible:outline-red' : 'border-line hover:border-line-strong',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    />
  );
}

export interface FieldProps {
  label: string;
  error?: string;
  children: (props: {
    id: string;
    'aria-describedby'?: string;
    'aria-invalid'?: boolean;
  }) => ReactNode;
}

export function Field({ label, error, children }: FieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-text">
        {label}
      </label>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error ? errorId : undefined,
      })}
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium text-red">
          {error}
        </p>
      ) : null}
    </div>
  );
}
