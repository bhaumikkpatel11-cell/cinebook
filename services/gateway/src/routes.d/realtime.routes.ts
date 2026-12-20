import type { RouteDef } from '../routes/types.js';

const realtimeRoutes: RouteDef[] = [
  {
    method: '*',
    path: '/socket.io',
    prefix: true,
    ws: true,
    auth: 'public',
    target: 'SERVICE_REALTIME_URL',
    targetDefault: 'http://localhost:4007',
  },
];

export default realtimeRoutes;
