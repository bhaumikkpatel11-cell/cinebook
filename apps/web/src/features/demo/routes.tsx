import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import type { NavItem } from '@/app/registry';
import { Spinner } from '@/design/components';

const DemoPage = lazy(() => import('./DemoPage'));

export const routes: RouteObject[] = [
  {
    path: '/demo',
    element: (
      <Suspense
        fallback={
          <div className="flex min-h-[60vh] items-center justify-center">
            <Spinner label="Loading live demo…" />
          </div>
        }
      >
        <DemoPage />
      </Suspense>
    ),
  },
];

export const nav: NavItem[] = [{ label: 'Live demo', to: '/demo', order: 30 }];

export const layout = 'shell' as const;
