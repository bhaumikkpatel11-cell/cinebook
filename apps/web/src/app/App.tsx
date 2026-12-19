import { useEffect } from 'react';
import { RouterProvider } from 'react-router';
import { setOnSessionExpired } from '@/lib/auth/refresh';
import { AppProviders } from './providers';
import { router } from './router';

export function App() {
  useEffect(() => {
    setOnSessionExpired(() => {
      const current = `${window.location.pathname}${window.location.search}`;
      if (!window.location.pathname.startsWith('/login')) {
        void router.navigate(`/login?next=${encodeURIComponent(current)}`);
      }
    });
    return () => setOnSessionExpired(null);
  }, []);

  return (
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  );
}
