import { loadConfig } from '@cinebook/config';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { z } from 'zod';
import { createMockProviderApp } from './app.js';

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4005),
  WEBHOOK_SECRET: z.string().min(16),
  PROVIDER_OK_DELAY_MS: z.coerce.number().int().min(10).max(120000).default(1000),
  PROVIDER_FAIL_DELAY_MS: z.coerce.number().int().min(10).max(120000).default(1000),
  PROVIDER_SLOW_DELAY_MS: z.coerce.number().int().min(10).max(120000).default(8000),
  PROVIDER_DUPE_INTERVAL_MS: z.coerce.number().int().min(10).max(10000).default(300),
  PROVIDER_REFUND_DELAY_MS: z.coerce.number().int().min(10).max(120000).default(1000),
  PROVIDER_WEBHOOK_RETRY_BASE_MS: z.coerce.number().int().min(10).max(10000).default(200),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

const config = loadConfig(ConfigSchema);
const logger = createLogger({ service: 'mock-payment-provider', level: config.LOG_LEVEL });

const { app, clearTimers } = createMockProviderApp({
  logger,
  webhookSecret: config.WEBHOOK_SECRET,
  okDelayMs: config.PROVIDER_OK_DELAY_MS,
  failDelayMs: config.PROVIDER_FAIL_DELAY_MS,
  slowDelayMs: config.PROVIDER_SLOW_DELAY_MS,
  dupeIntervalMs: config.PROVIDER_DUPE_INTERVAL_MS,
  refundDelayMs: config.PROVIDER_REFUND_DELAY_MS,
  retryBaseMs: config.PROVIDER_WEBHOOK_RETRY_BASE_MS,
});

await startServer(app, {
  port: config.PORT,
  logger,
  onShutdown: [
    async () => {
      clearTimers();
    },
  ],
});
