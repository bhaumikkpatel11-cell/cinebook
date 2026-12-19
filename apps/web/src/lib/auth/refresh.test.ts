import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/api/client';
import { resetAuthRefreshStateForTests, setOnSessionExpired } from '@/lib/auth/refresh';
import { useAuthStore } from '@/lib/auth/store';

let refreshCalls = 0;
let shouldRefreshSucceed = true;
let resourceCalls = 0;

const server = setupServer(
  http.post('/api/auth/refresh', async () => {
    refreshCalls += 1;
    await new Promise((r) => setTimeout(r, 25));
    if (!shouldRefreshSucceed) {
      return HttpResponse.json(
        { error: { code: 'INVALID_REFRESH', message: 'Expired', requestId: 'r1' } },
        { status: 401 },
      );
    }
    return HttpResponse.json({
      user: {
        id: '01960d8a-7f5b-7000-8000-000000000001',
        email: 'demo@cinebook.dev',
        name: 'Demo',
        role: 'USER',
      },
      accessToken: 'fresh-token',
      expiresIn: 900,
    });
  }),
  http.get('/api/protected/:id', ({ request }) => {
    resourceCalls += 1;
    if (request.headers.get('authorization') === 'Bearer fresh-token') {
      return HttpResponse.json({ ok: true });
    }
    return HttpResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Expired', requestId: 'p1' } },
      { status: 401 },
    );
  }),
);

describe('auth single-flight refresh', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  beforeEach(() => {
    refreshCalls = 0;
    resourceCalls = 0;
    shouldRefreshSucceed = true;
    resetAuthRefreshStateForTests();
    useAuthStore.getState().setSession({
      user: {
        id: '01960d8a-7f5b-7000-8000-000000000001',
        email: 'demo@cinebook.dev',
        name: 'Demo',
        role: 'USER',
      },
      accessToken: 'stale-token',
      expiresIn: 900,
    });
  });
  afterEach(() => server.resetHandlers());

  it('triggers exactly one refresh call for two concurrent 401 responses and retries both', async () => {
    const [r1, r2] = await Promise.all([
      apiFetch<{ ok: boolean }>('/protected/1'),
      apiFetch<{ ok: boolean }>('/protected/2'),
    ]);

    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
    expect(resourceCalls).toBe(4);
  });

  it('clears the session and triggers redirect handler when refresh fails', async () => {
    shouldRefreshSucceed = false;
    const onExpired = vi.fn();
    setOnSessionExpired(onExpired);

    await expect(apiFetch('/protected/1')).rejects.toThrow();
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(onExpired).toHaveBeenCalledTimes(1);
  });
});
