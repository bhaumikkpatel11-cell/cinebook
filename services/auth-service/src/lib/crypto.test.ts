import { describe, expect, it } from 'vitest';
import {
  buildClearRefreshCookieOptions,
  buildRefreshCookieOptions,
  generateRefreshToken,
  hashRefreshToken,
  isValidPasswordPolicy,
  parseCookieValue,
  REFRESH_COOKIE_PATH,
} from './crypto.js';
import { buildAccessTokenClaims } from './jwt.js';

describe('auth-service unit helpers', () => {
  it('enforces password policy (8-128 chars)', () => {
    expect(isValidPasswordPolicy('1234567')).toBe(false);
    expect(isValidPasswordPolicy('12345678')).toBe(true);
    expect(isValidPasswordPolicy('a'.repeat(128))).toBe(true);
    expect(isValidPasswordPolicy('a'.repeat(129))).toBe(false);
  });

  it('generates opaque random refresh tokens and deterministic SHA-256 hashes', () => {
    const t1 = generateRefreshToken();
    const t2 = generateRefreshToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(40);
    expect(hashRefreshToken(t1)).toHaveLength(64);
    expect(hashRefreshToken(t1)).toBe(hashRefreshToken(t1));
    expect(hashRefreshToken(t1)).not.toBe(hashRefreshToken(t2));
  });

  it('builds access token claims with expected expiry', () => {
    const claims = buildAccessTokenClaims(
      {
        id: '01960d8a-7f5b-7000-8000-000000000001',
        email: 'demo@cinebook.dev',
        name: 'Demo',
        role: 'USER',
      },
      {
        issuer: 'cinebook-auth',
        audience: 'cinebook',
        ttlSec: 900,
        nowSec: 1700000000,
      },
    );

    expect(claims).toEqual({
      sub: '01960d8a-7f5b-7000-8000-000000000001',
      role: 'USER',
      name: 'Demo',
      iss: 'cinebook-auth',
      aud: 'cinebook',
      iat: 1700000000,
      exp: 1700000900,
    });
  });

  it('builds httpOnly refresh cookie options and parses Cookie headers', () => {
    expect(buildRefreshCookieOptions({ secure: true, ttlDays: 7 })).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      path: REFRESH_COOKIE_PATH,
      secure: true,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    expect(buildClearRefreshCookieOptions(false)).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      path: REFRESH_COOKIE_PATH,
      secure: false,
    });

    expect(parseCookieValue('foo=bar; cb_refresh=tok%3D123; baz=1', 'cb_refresh')).toBe('tok=123');
    expect(parseCookieValue('foo=bar', 'cb_refresh')).toBeUndefined();
    expect(parseCookieValue(undefined, 'cb_refresh')).toBeUndefined();
  });
});
