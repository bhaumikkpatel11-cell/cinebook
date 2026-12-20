import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import { createRealtimeRuntime } from './app.js';
import { loadRealtimeConfig } from './config.js';

const config = loadRealtimeConfig();
const logger = createLogger({ service: 'realtime-service', level: config.LOG_LEVEL });

const redis = createRedis(config.REDIS_URL, {
  name: `realtime-${config.INSTANCE_ID}`,
  logger,
  enableOfflineQueue: true,
});

const runtime = createRealtimeRuntime({
  instanceId: config.INSTANCE_ID,
  logger,
  redis,
  authJwksUrl: config.AUTH_JWKS_URL,
  jwtIssuer: config.JWT_ISSUER,
  jwtAudience: config.JWT_AUDIENCE,
  webOrigins: config.WEB_ORIGINS,
  maxConnections: config.MAX_CONNECTIONS,
  eventsPerSec: config.EVENTS_PER_SEC,
});

await runtime.start();

await new Promise<void>((resolve, reject) => {
  runtime.httpServer.once('error', reject);
  runtime.httpServer.listen(config.PORT, () => resolve());
});

logger.info({ port: config.PORT, instanceId: config.INSTANCE_ID }, 'Realtime service listening');

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal, instanceId: config.INSTANCE_ID }, 'Shutting down realtime service');

  const forceTimer = setTimeout(() => {
    logger.warn('Forced exit after realtime shutdown timeout');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  try {
    await runtime.close();
    await redis.quit().catch(() => undefined);
    clearTimeout(forceTimer);
    logger.info({ instanceId: config.INSTANCE_ID }, 'Realtime graceful shutdown complete');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'Error during realtime shutdown');
    clearTimeout(forceTimer);
    process.exit(1);
  }
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
