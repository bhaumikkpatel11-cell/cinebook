import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { uuidv7 } from 'uuidv7';
import { ZodError } from 'zod';
import { getRequestId, withRequestContext, type Logger } from '@cinebook/logger';
import { AppError } from './errors.js';

export type ReadinessCheckResult = Record<string, 'ok' | 'fail'>;

export interface CreateAppOptions {
  service: string;
  logger: Logger;
  routes: (app: Express) => void;
  readiness: () => Promise<ReadinessCheckResult>;
  parseJson?: boolean;
}

function resolveRequestId(req: Request): string {
  const incoming = req.header('x-request-id');
  if (incoming && incoming.trim().length > 0 && incoming.length <= 128) {
    return incoming.trim();
  }
  return uuidv7();
}

function isMalformedJsonError(err: unknown): boolean {
  return err instanceof SyntaxError && 'status' in err && err.status === 400 && 'body' in err;
}

export function createApp(options: CreateAppOptions): Express {
  const { service, logger, routes, readiness, parseJson = true } = options;
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  if (parseJson) {
    app.use(express.json({ limit: '100kb' }));
  }

  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = resolveRequestId(req);
    res.locals.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    withRequestContext({ requestId }, () => {
      next();
    });
  });

  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => (res as Response).locals.requestId ?? uuidv7(),
      autoLogging: {
        ignore: (req) => req.url === '/health/live',
      },
    }),
  );

  app.get('/health/live', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok', service });
  });

  app.get('/health/ready', async (_req: Request, res: Response) => {
    try {
      const checks = await readiness();
      const allOk = Object.values(checks).every((status) => status === 'ok');
      res.status(allOk ? 200 : 503).json({
        status: allOk ? 'ok' : 'fail',
        service,
        checks,
      });
    } catch (err) {
      logger.error({ err }, 'Readiness check threw an error');
      res.status(503).json({
        status: 'fail',
        service,
        checks: { readiness: 'fail' },
      });
    }
  });

  routes(app);

  app.use((req: Request, res: Response) => {
    const requestId = (res.locals.requestId as string | undefined) ?? getRequestId() ?? 'unknown';
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.path} not found`,
        requestId,
      },
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const requestId = (res.locals.requestId as string | undefined) ?? getRequestId() ?? 'unknown';

    if (err instanceof AppError) {
      res.status(err.status).json({
        error: {
          code: err.code,
          message: err.message,
          requestId,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Request validation failed',
          requestId,
          details: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            code: issue.code,
            message: issue.message,
          })),
        },
      });
      return;
    }

    if (isMalformedJsonError(err)) {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Request body contains invalid JSON',
          requestId,
        },
      });
      return;
    }

    logger.error({ err, requestId }, 'Unhandled request error');
    const isProduction = process.env.NODE_ENV === 'production';
    res.status(500).json({
      error: {
        code: 'INTERNAL',
        message: isProduction
          ? 'Internal server error'
          : err instanceof Error
            ? err.message
            : 'Internal server error',
        requestId,
      },
    });
  });

  return app;
}
