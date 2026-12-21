import { setup as bookingSetup, default as bookingDefault } from './booking-flow.js';

export const options = {
  setupTimeout: '3m',
  vus: Number(__ENV.SOAK_VUS || 60),
  duration: __ENV.SOAK_DURATION || '15m',
  thresholds: {
    hold_duration: ['p(95)<300'],
    payment_duration: ['p(95)<300'],
    hold_to_confirmed_duration: ['p(95)<3000'],
    unexpected_errors: ['rate<0.02'],
  },
};

export const setup = bookingSetup;
export default bookingDefault;
