import type { RouteDef } from '../routes/types.js';

const parsedHoldLimit = Number(process.env.BOOKING_HOLD_RATE_LIMIT ?? 20);
const holdRateLimit =
  Number.isFinite(parsedHoldLimit) && parsedHoldLimit > 0 ? parsedHoldLimit : 20;

const bookingRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/shows/:id/seats',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'optional',
  },
  {
    method: 'GET',
    path: '/api/availability',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'public',
  },
  {
    method: 'POST',
    path: '/api/bookings/hold',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'user',
    rateLimit: { points: holdRateLimit, windowSec: 60, by: 'user' },
  },
  {
    method: 'DELETE',
    path: '/api/bookings/:id/hold',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'user',
  },
  {
    method: 'GET',
    path: '/api/bookings/:id',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'user',
  },
  {
    method: 'POST',
    path: '/api/bookings/:id/cancel',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'user',
  },
  {
    method: 'GET',
    path: '/api/me/bookings',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'user',
  },
];

export default bookingRoutes;
