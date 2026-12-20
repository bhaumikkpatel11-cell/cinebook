import type { RouteDef } from '../routes/types.js';

const parsedSignupLimit = Number(process.env.AUTH_SIGNUP_RATE_LIMIT ?? 5);
const signupRateLimit =
  Number.isFinite(parsedSignupLimit) && parsedSignupLimit > 0 ? parsedSignupLimit : 5;

const parsedLoginLimit = Number(process.env.AUTH_LOGIN_RATE_LIMIT ?? 10);
const loginRateLimit =
  Number.isFinite(parsedLoginLimit) && parsedLoginLimit > 0 ? parsedLoginLimit : 10;

const authRoutes: RouteDef[] = [
  {
    method: 'POST',
    path: '/api/auth/signup',
    target: 'SERVICE_AUTH_URL',
    rewrite: ['/api/auth', '/auth'],
    auth: 'public',
    rateLimit: { points: signupRateLimit, windowSec: 60, by: 'ip' },
  },
  {
    method: 'POST',
    path: '/api/auth/login',
    target: 'SERVICE_AUTH_URL',
    rewrite: ['/api/auth', '/auth'],
    auth: 'public',
    rateLimit: { points: loginRateLimit, windowSec: 60, by: 'ip' },
  },
  {
    method: 'POST',
    path: '/api/auth/refresh',
    target: 'SERVICE_AUTH_URL',
    rewrite: ['/api/auth', '/auth'],
    auth: 'public',
    rateLimit: { points: 30, windowSec: 60, by: 'ip' },
  },
  {
    method: 'POST',
    path: '/api/auth/logout',
    target: 'SERVICE_AUTH_URL',
    rewrite: ['/api/auth', '/auth'],
    auth: 'public',
    rateLimit: { points: 30, windowSec: 60, by: 'ip' },
  },
  {
    method: 'GET',
    path: '/api/auth/me',
    target: 'SERVICE_AUTH_URL',
    rewrite: ['/api/auth', '/auth'],
    auth: 'user',
  },
];

export default authRoutes;
