import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Spinner } from '@/design/components';
import { RequireAuth } from '@/lib/auth/guards';

const CheckoutPage = lazy(() => import('./CheckoutPage'));

export const routes: RouteObject[] = [
  {
    path: '/checkout/:bookingId',
    element: (
      <RequireAuth>
        <Suspense
          fallback={
            <div className="flex min-h-[60vh] items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <CheckoutPage />
        </Suspense>
      </RequireAuth>
    ),
  },
];

export const layout = 'bare' as const;
