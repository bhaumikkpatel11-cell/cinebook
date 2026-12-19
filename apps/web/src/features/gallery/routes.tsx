import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Spinner } from '@/design/components';

// Dev-only component gallery; completely excluded from production builds.
export const routes: RouteObject[] = import.meta.env.DEV
  ? (() => {
      const GalleryPage = lazy(() => import('./GalleryPage'));
      return [
        {
          path: '/dev/gallery',
          element: (
            <Suspense
              fallback={
                <div className="flex min-h-[40vh] items-center justify-center">
                  <Spinner />
                </div>
              }
            >
              <GalleryPage />
            </Suspense>
          ),
        },
      ];
    })()
  : [];

export const layout = 'shell' as const;
