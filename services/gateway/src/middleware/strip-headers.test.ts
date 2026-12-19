import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { stripIdentityHeaders } from './strip-headers.js';

describe('stripIdentityHeaders', () => {
  it('removes x-user-id, x-user-role, x-internal-token, and x-forwarded-user* while preserving other headers', () => {
    const req = {
      headers: {
        'x-user-id': 'spoofed-id',
        'x-user-role': 'ADMIN',
        'x-internal-token': 'spoofed-token',
        'x-forwarded-user': 'spoofed',
        'x-forwarded-user-email': 'evil@example.com',
        'x-request-id': 'keep-me',
        authorization: 'Bearer keep-token',
      },
    } as unknown as Request;
    const res = {} as Response;
    const next = vi.fn() as unknown as NextFunction;

    stripIdentityHeaders(req, res, next);

    expect(req.headers['x-user-id']).toBeUndefined();
    expect(req.headers['x-user-role']).toBeUndefined();
    expect(req.headers['x-internal-token']).toBeUndefined();
    expect(req.headers['x-forwarded-user']).toBeUndefined();
    expect(req.headers['x-forwarded-user-email']).toBeUndefined();
    expect(req.headers['x-request-id']).toBe('keep-me');
    expect(req.headers.authorization).toBe('Bearer keep-token');
    expect(next).toHaveBeenCalledOnce();
  });
});
