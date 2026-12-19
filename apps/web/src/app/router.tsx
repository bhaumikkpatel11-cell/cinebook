import { createBrowserRouter } from 'react-router';
import { NotFoundPage, RouteErrorBoundary } from './errors/NotFound';
import { AppShell } from './layout/AppShell';
import { featureRegistry } from './registry';

export const router = createBrowserRouter([
  ...featureRegistry.bareRoutes.map((route) => ({
    ...route,
    errorElement: <RouteErrorBoundary />,
  })),
  {
    element: <AppShell navItems={featureRegistry.navItems} />,
    errorElement: <RouteErrorBoundary />,
    children: [
      ...featureRegistry.shellRoutes,
      {
        path: '*',
        element: <NotFoundPage />,
      },
    ],
  },
]);
