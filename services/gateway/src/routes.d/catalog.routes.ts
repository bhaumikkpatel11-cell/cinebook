import type { RouteDef } from '../routes/types.js';

const catalogRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/cities',
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'public',
  },
  {
    method: 'GET',
    path: '/api/movies',
    prefix: true,
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'public',
  },
  {
    // Exact path only (not prefix) so Phase 5 can mount /api/shows/:id/seats on booking-service.
    method: 'GET',
    path: '/api/shows/:id',
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'public',
  },
  {
    method: '*',
    path: '/api/admin/movies',
    prefix: true,
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: '*',
    path: '/api/admin/theaters',
    prefix: true,
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: '*',
    path: '/api/admin/screens',
    prefix: true,
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
  {
    method: '*',
    path: '/api/admin/shows',
    prefix: true,
    target: 'SERVICE_CATALOG_URL',
    targetDefault: 'http://localhost:4002',
    rewrite: ['/api', ''],
    auth: 'admin',
  },
];

export default catalogRoutes;
