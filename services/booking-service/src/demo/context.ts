import { AsyncLocalStorage } from 'node:async_hooks';

export const DEMO_SHOW_ID = '00000000-0000-4000-8000-00000000de30';
export const DEMO_SEAT_CODE = 'E7';

export interface DemoRequestContext {
  isDemo: boolean;
  skipRedisLock: boolean;
}

export const demoRequestContext = new AsyncLocalStorage<DemoRequestContext>();
