import { useEffect, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { ToastViewport } from '@/design/components';
import { createQueryClient } from '@/lib/api/queryClient';
import { refreshSessionSingleFlight } from '@/lib/auth/refresh';
import { useAuthStore } from '@/lib/auth/store';

const queryClient = createQueryClient();

export function AppProviders({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (useAuthStore.getState().status === 'unknown') {
      void refreshSessionSingleFlight();
    }
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <QueryClientProvider client={queryClient}>
        {children}
        <ToastViewport />
      </QueryClientProvider>
    </MotionConfig>
  );
}
