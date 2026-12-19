import { AuthResponse } from '@cinebook/contracts/auth';
import { useAuthStore } from './store';

let inFlightRefresh: Promise<string | null> | null = null;
let onExpiredHandler: (() => void) | null = null;
let proactiveTimer: number | null = null;

export function setOnSessionExpired(handler: (() => void) | null): void {
  onExpiredHandler = handler;
}

export function clearProactiveRefresh(): void {
  if (proactiveTimer !== null) {
    window.clearTimeout(proactiveTimer);
    proactiveTimer = null;
  }
}

export function scheduleProactiveRefresh(expiresInSec: number): void {
  clearProactiveRefresh();
  const delayMs = Math.max(5_000, expiresInSec * 1000 - 60_000);
  proactiveTimer = window.setTimeout(() => {
    if (
      document.visibilityState === 'visible' &&
      useAuthStore.getState().status === 'authenticated'
    ) {
      void refreshSessionSingleFlight();
    }
  }, delayMs);
}

/**
 * Single-flight session refresh backed by the httpOnly cb_refresh cookie.
 * Concurrent 401 callers share the same in-flight promise so only one rotation fires.
 */
export async function refreshSessionSingleFlight(): Promise<string | null> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    try {
      const response = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: {
          accept: 'application/json',
          'x-request-id':
            typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `cb-${Date.now()}`,
        },
      });

      if (!response.ok) {
        clearProactiveRefresh();
        useAuthStore.getState().clearSession();
        return null;
      }

      const json = (await response.json()) as unknown;
      const parsed = AuthResponse.safeParse(json);
      if (!parsed.success) {
        clearProactiveRefresh();
        useAuthStore.getState().clearSession();
        return null;
      }

      useAuthStore.getState().setSession(parsed.data);
      scheduleProactiveRefresh(parsed.data.expiresIn);
      return parsed.data.accessToken;
    } catch {
      clearProactiveRefresh();
      useAuthStore.getState().clearSession();
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export function notifySessionExpired(): void {
  clearProactiveRefresh();
  useAuthStore.getState().clearSession();
  onExpiredHandler?.();
}

export function resetAuthRefreshStateForTests(): void {
  inFlightRefresh = null;
  onExpiredHandler = null;
  clearProactiveRefresh();
}
