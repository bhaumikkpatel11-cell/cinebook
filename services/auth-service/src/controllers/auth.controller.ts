import type { LoginBody, SignupBody } from '@cinebook/contracts/auth';
import { unauthorized, type AuthContext } from '@cinebook/http';
import type { Request, Response } from 'express';
import {
  buildClearRefreshCookieOptions,
  buildRefreshCookieOptions,
  parseCookieValue,
  REFRESH_COOKIE_NAME,
} from '../lib/crypto.js';
import type { AuthService, SessionMeta } from '../services/auth.service.js';

export interface AuthControllerOptions {
  authService: AuthService;
  cookieSecure: boolean;
  refreshTokenTtlDays: number;
}

function extractSessionMeta(req: Request): SessionMeta {
  const userAgent = req.header('user-agent')?.slice(0, 512) ?? null;
  const ip = req.ip ?? null;
  return { userAgent, ip };
}

export function createAuthController(options: AuthControllerOptions) {
  const { authService, cookieSecure, refreshTokenTtlDays } = options;
  const cookieOpts = buildRefreshCookieOptions({
    secure: cookieSecure,
    ttlDays: refreshTokenTtlDays,
  });
  const clearOpts = buildClearRefreshCookieOptions(cookieSecure);

  return {
    async signup(req: Request, res: Response) {
      const result = await authService.signup(req.body as SignupBody, extractSessionMeta(req));
      res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, cookieOpts);
      res.status(201).json(result.response);
    },

    async login(req: Request, res: Response) {
      const result = await authService.login(req.body as LoginBody, extractSessionMeta(req));
      res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, cookieOpts);
      res.status(200).json(result.response);
    },

    async refresh(req: Request, res: Response) {
      const rawToken = parseCookieValue(req.header('cookie'), REFRESH_COOKIE_NAME);
      const result = await authService.refresh(rawToken, extractSessionMeta(req));

      if (result.kind === 'reused') {
        res.clearCookie(REFRESH_COOKIE_NAME, clearOpts);
        throw unauthorized('REFRESH_REUSED', 'Refresh token was already used; session revoked');
      }

      if (result.kind === 'invalid') {
        res.clearCookie(REFRESH_COOKIE_NAME, clearOpts);
        throw unauthorized('INVALID_REFRESH', 'Invalid or expired refresh token');
      }

      res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, cookieOpts);
      res.status(200).json(result.response);
    },

    async logout(req: Request, res: Response) {
      const rawToken = parseCookieValue(req.header('cookie'), REFRESH_COOKIE_NAME);
      await authService.logout(rawToken);
      res.clearCookie(REFRESH_COOKIE_NAME, clearOpts);
      res.status(204).send();
    },

    async me(_req: Request, res: Response) {
      const auth = res.locals.auth as AuthContext;
      const user = await authService.getUserById(auth.userId);
      res.status(200).json(user);
    },

    async internalGetUser(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const user = await authService.getUserById(id);
      res.status(200).json(user);
    },

    jwks(_req: Request, res: Response) {
      res.setHeader('cache-control', 'public, max-age=300');
      res.status(200).json(authService.getJwks());
    },
  };
}
