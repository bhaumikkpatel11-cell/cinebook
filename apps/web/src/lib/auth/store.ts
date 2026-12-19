import type { AuthResponse, AuthUser } from '@cinebook/contracts/auth';
import { create } from 'zustand';

export type AuthStatus = 'unknown' | 'authenticated' | 'anonymous';

interface AuthState {
  user: AuthUser | null;
  accessToken: string | null;
  expiresAt: number | null;
  status: AuthStatus;
  setSession: (auth: AuthResponse) => void;
  clearSession: () => void;
  setAnonymous: () => void;
}

/**
 * Memory-only auth store.
 * Access tokens are intentionally never persisted to localStorage or sessionStorage.
 */
export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  accessToken: null,
  expiresAt: null,
  status: 'unknown',
  setSession(auth) {
    set({
      user: auth.user,
      accessToken: auth.accessToken,
      expiresAt: Date.now() + auth.expiresIn * 1000,
      status: 'authenticated',
    });
  },
  clearSession() {
    set({
      user: null,
      accessToken: null,
      expiresAt: null,
      status: 'anonymous',
    });
  },
  setAnonymous() {
    set({
      user: null,
      accessToken: null,
      expiresAt: null,
      status: 'anonymous',
    });
  },
}));
