import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface VerifiedIdentity {
  userId: string;
  role: 'USER' | 'ADMIN';
  name?: string;
}

export interface JwtVerifier {
  verifyBearer: (authHeader: string | undefined) => Promise<VerifiedIdentity | null>;
  checkJwksReachable: () => Promise<'ok' | 'fail'>;
}

export function createJwtVerifier(options: {
  jwksUrl: string;
  issuer: string;
  audience: string;
}): JwtVerifier {
  const jwksUri = new URL(options.jwksUrl);
  const jwks = createRemoteJWKSet(jwksUri, {
    timeoutDuration: 3000,
    cooldownDuration: 1000,
  });

  return {
    async verifyBearer(authHeader: string | undefined): Promise<VerifiedIdentity | null> {
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return null;
      }
      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        return null;
      }

      try {
        const { payload } = await jwtVerify(token, jwks, {
          issuer: options.issuer,
          audience: options.audience,
          algorithms: ['ES256'],
        });
        if (typeof payload.sub !== 'string' || !payload.sub) {
          return null;
        }
        const role = payload.role === 'ADMIN' ? 'ADMIN' : 'USER';
        return {
          userId: payload.sub,
          role,
          name: typeof payload.name === 'string' ? payload.name : undefined,
        };
      } catch {
        return null;
      }
    },

    async checkJwksReachable(): Promise<'ok' | 'fail'> {
      try {
        const res = await fetch(jwksUri, {
          method: 'GET',
          signal: AbortSignal.timeout(2000),
        });
        return res.ok ? 'ok' : 'fail';
      } catch {
        return 'fail';
      }
    },
  };
}
