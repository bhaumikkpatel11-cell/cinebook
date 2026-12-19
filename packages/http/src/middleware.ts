import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { updateRequestContext } from '@cinebook/logger';
import type { ZodTypeAny } from 'zod';
import { forbidden, unauthorized } from './errors.js';

export type UserRole = 'USER' | 'ADMIN';

export interface AuthContext {
  userId: string;
  role: UserRole;
}

export interface ValidateSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

export function validate(schemas: ValidateSchemas): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      if (schemas.params) {
        req.params = schemas.params.parse(req.params) as Request['params'];
      }
      if (schemas.query) {
        // In Express 5, req.query is a read-only getter; store parsed query on res.locals.query.
        res.locals.query = schemas.query.parse(req.query);
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function trustInternal(internalToken: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const provided = req.header('x-internal-token');
    if (!provided || !safeEqual(provided, internalToken)) {
      next();
      return;
    }

    const userId = req.header('x-user-id');
    const rawRole = req.header('x-user-role');
    if (userId) {
      const role: UserRole = rawRole === 'ADMIN' ? 'ADMIN' : 'USER';
      const auth: AuthContext = { userId, role };
      res.locals.auth = auth;
      updateRequestContext({ userId });
    }
    next();
  };
}

export function requireAuth(): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction) => {
    const auth = res.locals.auth as AuthContext | undefined;
    if (!auth?.userId) {
      next(unauthorized('UNAUTHORIZED', 'Authentication required'));
      return;
    }
    next();
  };
}

export function requireRole(role: UserRole): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction) => {
    const auth = res.locals.auth as AuthContext | undefined;
    if (!auth?.userId) {
      next(unauthorized('UNAUTHORIZED', 'Authentication required'));
      return;
    }
    if (auth.role !== role) {
      next(forbidden('FORBIDDEN', `Role ${role} is required`));
      return;
    }
    next();
  };
}
