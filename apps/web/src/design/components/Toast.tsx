import { create } from 'zustand';
import { X } from 'lucide-react';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

interface ToastStore {
  items: ToastItem[];
  push: (message: string, tone?: ToastTone) => void;
  dismiss: (id: string) => void;
}

let counter = 0;

export const useToastStore = create<ToastStore>((set) => ({
  items: [],
  push(message, tone = 'info') {
    const id = `toast-${++counter}`;
    set((s) => ({ items: [...s.items, { id, message, tone }] }));
    window.setTimeout(() => {
      set((s) => ({ items: s.items.filter((item) => item.id !== id) }));
    }, 4000);
  },
  dismiss(id) {
    set((s) => ({ items: s.items.filter((item) => item.id !== id) }));
  },
}));

const TONE_CLASS: Record<ToastTone, string> = {
  info: 'border-line-strong text-text',
  success: 'border-green/50 text-green',
  error: 'border-red/50 text-red',
};

export function ToastViewport() {
  const items = useToastStore((s) => s.items);
  const dismiss = useToastStore((s) => s.dismiss);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed left-4 right-4 top-4 z-50 flex flex-col gap-2 sm:bottom-5 sm:left-auto sm:right-5 sm:top-auto sm:w-full sm:max-w-sm"
    >
      {items.map((item) => (
        <div
          key={item.id}
          role="status"
          className={[
            'flex items-center justify-between gap-3 rounded-[16px] border bg-surface px-4 py-3 text-sm shadow-lg',
            TONE_CLASS[item.tone],
          ].join(' ')}
        >
          <span>{item.message}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => dismiss(item.id)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-text cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
