import type { RouteDef } from '../routes/types.js';

const adminRoutes: RouteDef[] = [
  // Booking admin stats, conflicts, streams, DLQ, show stats, bookings list
  {
    method: 'GET',
    path: '/api/admin/stats',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'GET',
    path: '/api/admin/stats/conflicts',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'GET',
    path: '/api/admin/system/streams',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'POST',
    path: '/api/admin/system/dlq/:id/replay',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'DELETE',
    path: '/api/admin/system/dlq/:id',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'GET',
    path: '/api/admin/shows/stats',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'GET',
    path: '/api/admin/bookings',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  // Payment admin stats (distinct path so no conflict with booking /api/admin/stats)
  {
    method: 'GET',
    path: '/api/admin/payments/stats',
    target: 'SERVICE_PAYMENT_URL',
    targetDefault: 'http://localhost:4004',
    rewrite: ['/api/admin/payments', '/admin'],
    auth: 'admin',
  },
  // Catalog admin listings (CRUD routes already registered in catalog.routes.ts)
  {
    method: 'GET',
    path: '/api/admin/shows',
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'GET',
    path: '/api/admin/movies',
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: 'GET',
    path: '/api/admin/theaters',
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
];

export default adminRoutes;
