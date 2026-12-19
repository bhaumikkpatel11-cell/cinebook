import type { NextFunction, Request, Response } from 'express';

const EXACT_SPOOF_HEADERS = new Set(['x-user-id', 'x-user-role', 'x-internal-token']);

export function isSpoofableHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return EXACT_SPOOF_HEADERS.has(lower) || lower.startsWith('x-forwarded-user');
}

export function stripIdentityHeaders(req: Request, _res: Response, next: NextFunction): void {
  for (const headerName of Object.keys(req.headers)) {
    if (isSpoofableHeader(headerName)) {
      delete req.headers[headerName];
    }
  }
  next();
}
