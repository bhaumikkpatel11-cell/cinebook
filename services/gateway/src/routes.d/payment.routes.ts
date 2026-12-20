import type { RouteDef } from '../routes/types.js';

const paymentRoutes: RouteDef[] = [
  {
    method: 'POST',
    path: '/api/payments',
    target: 'SERVICE_PAYMENT_URL',
    targetDefault: 'http://localhost:4004',
    rewrite: ['/api', ''],
    auth: 'user',
    rateLimit: { points: 10, windowSec: 60, by: 'user' },
  },
  {
    method: 'GET',
    path: '/api/payments',
    target: 'SERVICE_PAYMENT_URL',
    targetDefault: 'http://localhost:4004',
    rewrite: ['/api', ''],
    auth: 'user',
  },
  {
    method: 'GET',
    path: '/api/payments/:id',
    target: 'SERVICE_PAYMENT_URL',
    targetDefault: 'http://localhost:4004',
    rewrite: ['/api', ''],
    auth: 'user',
  },
];

export default paymentRoutes;
