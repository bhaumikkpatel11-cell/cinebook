import type { RouteDef } from '../routes/types.js';

const demoRoutes: RouteDef[] = [
  {
    method: 'POST',
    path: '/api/demo/race',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'public',
    rateLimit: { points: 3, windowSec: 60, by: 'ip' },
  },
  {
    method: 'GET',
    path: '/api/demo/race/:runId',
    target: 'SERVICE_BOOKING_URL',
    targetDefault: 'http://localhost:4003',
    rewrite: ['/api', ''],
    auth: 'public',
  },
];

export default demoRoutes;
