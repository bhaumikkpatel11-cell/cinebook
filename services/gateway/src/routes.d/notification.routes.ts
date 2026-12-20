import type { RouteDef } from '../routes/types.js';

const notificationRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/tickets/:bookingId.pdf',
    target: 'SERVICE_NOTIFICATION_URL',
    targetDefault: 'http://localhost:4006',
    rewrite: ['/api', ''],
    auth: 'user',
  },
];

export default notificationRoutes;
