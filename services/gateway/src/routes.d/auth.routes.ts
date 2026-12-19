import type { RouteDef } from '../routes/types.js';

const authRoutes: RouteDef[] = [
  {
    method: 'POST',
    path: '/api/auth/signup',
    target: 'SERVICE_AUTH_URL',
    rewrite: ['/api/auth', '/auth'],
    auth: 'public',
    rateLimit: { points: 5, windowSec: 60, by: 'ip' },
  },
  {
    method: 'POST',
    path: '/api/auth/login',
    target: 'SERVICE_AUTH_URL',
    rewrite: ['/api/auth', '/auth'],
    auth: 'public',
    rateLimit: { points: 10, windowSec: 60, by: 'ip' },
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
