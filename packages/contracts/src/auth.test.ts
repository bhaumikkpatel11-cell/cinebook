import { describe, expect, it } from 'vitest';
import { AccessTokenClaims, AuthResponse, AuthUser, LoginBody, SignupBody } from './auth.js';

describe('@cinebook/contracts/auth', () => {
  it('validates and normalizes SignupBody', () => {
    const parsed = SignupBody.parse({
      email: '  Alice@Example.COM ',
      password: 'strong-password-1',
      name: '  Alice  ',
    });
    expect(parsed).toEqual({
      email: 'alice@example.com',
      password: 'strong-password-1',
      name: 'Alice',
    });

    expect(SignupBody.safeParse({ email: 'a@b.com', password: 'short', name: 'A' }).success).toBe(
      false,
    );
    expect(
      SignupBody.safeParse({ email: 'a@b.com', password: 'x'.repeat(129), name: 'A' }).success,
    ).toBe(false);
  });

  it('validates LoginBody', () => {
    const parsed = LoginBody.parse({ email: 'User@CineBook.dev', password: 'secret' });
    expect(parsed.email).toBe('user@cinebook.dev');
    expect(LoginBody.safeParse({ email: 'bad', password: 'secret' }).success).toBe(false);
  });

  it('validates AuthUser, AuthResponse, and AccessTokenClaims', () => {
    const user = AuthUser.parse({
      id: '01960d8a-7f5b-7000-8000-000000000001',
      email: 'alice@example.com',
      name: 'Alice',
      role: 'USER',
    });

    const response = AuthResponse.parse({
      user,
      accessToken: 'eyJhbGciOiJFUzI1NiJ9.payload.sig',
      expiresIn: 900,
    });
    expect(response.expiresIn).toBe(900);

    const claims = AccessTokenClaims.parse({
      sub: user.id,
      role: 'ADMIN',
      name: 'Alice',
      iss: 'cinebook-auth',
      aud: 'cinebook',
      iat: 1700000000,
      exp: 1700000900,
    });
    expect(claims.role).toBe('ADMIN');
  });
});
