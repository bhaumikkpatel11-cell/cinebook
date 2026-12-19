import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useAuthStore } from '@/lib/auth/store';
import LoginPage from './LoginPage';

let mode: 'invalid' | 'ratelimit' | 'ok' = 'invalid';

const server = setupServer(
  http.post('/api/auth/login', () => {
    if (mode === 'invalid') {
      return HttpResponse.json(
        { error: { code: 'INVALID_CREDENTIALS', message: 'Bad login', requestId: 'l1' } },
        { status: 401 },
      );
    }
    if (mode === 'ratelimit') {
      return HttpResponse.json(
        { error: { code: 'RATE_LIMITED', message: 'Too many requests', requestId: 'l2' } },
        { status: 429, headers: { 'Retry-After': '42' } },
      );
    }
    return HttpResponse.json({
      user: {
        id: '01960d8a-7f5b-7000-8000-000000000001',
        email: 'demo@cinebook.dev',
        name: 'Demo User',
        role: 'USER',
      },
      accessToken: 'jwt-ok',
      expiresIn: 900,
    });
  }),
);

describe('LoginPage', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  afterEach(() => {
    server.resetHandlers();
    useAuthStore.getState().clearSession();
  });

  function renderLogin() {
    const router = createMemoryRouter(
      [
        { path: '/login', element: <LoginPage /> },
        { path: '/target', element: <div>Target Page</div> },
      ],
      { initialEntries: ['/login?next=/target'] },
    );
    render(<RouterProvider router={router} />);
    return router;
  }

  it('shows inline INVALID_CREDENTIALS, 429 retry seconds, and redirects to next on success', async () => {
    const user = userEvent.setup();
    mode = 'invalid';
    renderLogin();

    await user.type(screen.getByLabelText('Email'), 'demo@cinebook.dev');
    await user.type(screen.getByLabelText('Password'), 'wrongpass123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();

    mode = 'ratelimit';
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/try again in 42 seconds/i)).toBeInTheDocument();

    mode = 'ok';
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Target Page')).toBeInTheDocument();
  });
});
