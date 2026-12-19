import { LoginBody, SignupBody } from '@cinebook/contracts/auth';
import { uuid } from '@cinebook/contracts/common';
import { requireAuth, trustInternal, unauthorized, validate } from '@cinebook/http';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { createAuthController } from '../controllers/auth.controller.js';
import { safeTokenEqual } from '../lib/crypto.js';
import type { AuthService } from '../services/auth.service.js';

export interface RegisterAuthRoutesOptions {
  authService: AuthService;
  internalToken: string;
  cookieSecure: boolean;
  refreshTokenTtlDays: number;
}

const idParams = z.object({ id: uuid });

function requireInternalToken(expectedToken: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const provided = req.header('x-internal-token');
    if (!safeTokenEqual(provided, expectedToken)) {
      next(unauthorized('UNAUTHORIZED', 'Valid internal token required'));
      return;
    }
    next();
  };
}

export function registerAuthRoutes(app: Express, options: RegisterAuthRoutesOptions): void {
  const controller = createAuthController({
    authService: options.authService,
    cookieSecure: options.cookieSecure,
    refreshTokenTtlDays: options.refreshTokenTtlDays,
  });

  app.post('/auth/signup', validate({ body: SignupBody }), controller.signup);
  app.post('/auth/login', validate({ body: LoginBody }), controller.login);
  app.post('/auth/refresh', controller.refresh);
  app.post('/auth/logout', controller.logout);
  app.get('/auth/me', trustInternal(options.internalToken), requireAuth(), controller.me);

  app.get(
    '/internal/users/:id',
    requireInternalToken(options.internalToken),
    validate({ params: idParams }),
    controller.internalGetUser,
  );
  app.get('/internal/jwks.json', controller.jwks);
}
