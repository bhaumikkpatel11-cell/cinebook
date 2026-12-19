import type { Server } from 'node:http';
import type { Express } from 'express';
import type { Logger } from '@cinebook/logger';

export interface StartServerOptions {
  port: number;
  logger: Logger;
  onShutdown?: Array<() => Promise<void>>;
  shutdownTimeoutMs?: number;
}

export async function startServer(app: Express, options: StartServerOptions): Promise<Server> {
  const { port, logger, onShutdown = [], shutdownTimeoutMs = 10_000 } = options;

  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(port, () => resolve(s));
    s.once('error', reject);
  });

  logger.info({ port }, 'HTTP server listening');

  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutdown signal received; draining in-flight requests');

    const forceTimer = setTimeout(() => {
      logger.warn({ timeoutMs: shutdownTimeoutMs }, 'Forcing remaining HTTP connections closed');
      server.closeAllConnections();
    }, shutdownTimeoutMs);
    forceTimer.unref();

    try {
      await new Promise<void>((resolve) => {
        server.close((err) => {
          if (err) {
            logger.error({ err }, 'Error while closing HTTP server');
          }
          resolve();
        });
      });
    } finally {
      clearTimeout(forceTimer);
    }

    for (const hook of onShutdown) {
      try {
        await hook();
      } catch (err) {
        logger.error({ err }, 'Error during shutdown hook');
      }
    }

    logger.info('Graceful shutdown complete');
    process.exit(0);
  };

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });

  return server;
}
