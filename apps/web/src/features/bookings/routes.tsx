import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import type { NavItem } from '@/app/registry';
import { Spinner } from '@/design/components';
import { RequireAuth } from '@/lib/auth/guards';

const MyBookingsPage = lazy(() => import('./MyBookingsPage'));
const TicketPage = lazy(() => import('./TicketPage'));

export const routes: RouteObject[] = [
  {
    path: '/bookings',
    element: (
      <RequireAuth>
        <Suspense
          fallback={
            <div className="flex min-h-[60vh] items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <MyBookingsPage />
        </Suspense>
      </RequireAuth>
    ),
  },
  {
    path: '/bookings/:id',
    element: (
      <RequireAuth>
        <Suspense
          fallback={
            <div className="flex min-h-[60vh] items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <TicketPage />
        </Suspense>
      </RequireAuth>
    ),
  },
];

export const nav: NavItem[] = [{ label: 'My bookings', to: '/bookings', order: 20, auth: 'user' }];

export const layout = 'shell' as const;
