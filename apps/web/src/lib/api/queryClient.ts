import { QueryClient } from '@tanstack/react-query';
import { isApiError } from './errors';

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        refetchOnWindowFocus: false,
        retry(failureCount, error) {
          if (failureCount >= 2) return false;
          // Never retry 4xx errors.
          if (isApiError(error) && error.status >= 400 && error.status < 500) {
            return false;
          }
          return true;
        },
      },
      mutations: {
        retry: false,
      },
    },
  });
}
