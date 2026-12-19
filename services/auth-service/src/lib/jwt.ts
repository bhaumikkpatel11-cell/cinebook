import type { AuthUser } from '@cinebook/contracts/auth';
import {
  exportJWK,
  exportPKCS8,
  exportSPKI,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  SignJWT,
  type JWK,
  type KeyLike,
} from 'jose';
import { uuidv7 } from 'uuidv7';

export interface JwtKeyConfig {
  privateKeyBase64: string;
  publicKeyBase64: string;
  keyId: string;
  issuer: string;
  audience: string;
  accessTokenTtlSec: number;
}

export interface JwtSigner {
  keyId: string;
  issuer: string;
  audience: string;
  accessTokenTtlSec: number;
  signAccessToken: (user: AuthUser) => Promise<string>;
  getJwks: () => { keys: JWK[] };
}

export function buildAccessTokenClaims(
  user: AuthUser,
  opts: { issuer: string; audience: string; ttlSec: number; nowSec?: number },
) {
  const iat = opts.nowSec ?? Math.floor(Date.now() / 1000);
  return {
    sub: user.id,
    role: user.role,
    name: user.name,
    iss: opts.issuer,
    aud: opts.audience,
    iat,
    exp: iat + opts.ttlSec,
  };
}

function decodeBase64Pem(base64: string): string {
  return Buffer.from(base64, 'base64').toString('utf8');
}

export async function createJwtSigner(config: JwtKeyConfig): Promise<JwtSigner> {
  const privatePem = decodeBase64Pem(config.privateKeyBase64);
  const publicPem = decodeBase64Pem(config.publicKeyBase64);

  const privateKey: KeyLike = await importPKCS8(privatePem, 'ES256');
  const publicKey: KeyLike = await importSPKI(publicPem, 'ES256');

  const publicJwk = await exportJWK(publicKey);
  const jwkWithMeta: JWK = {
    ...publicJwk,
    kid: config.keyId,
    alg: 'ES256',
    use: 'sig',
  };

  return {
    keyId: config.keyId,
    issuer: config.issuer,
    audience: config.audience,
    accessTokenTtlSec: config.accessTokenTtlSec,
    async signAccessToken(user: AuthUser): Promise<string> {
      const claims = buildAccessTokenClaims(user, {
        issuer: config.issuer,
        audience: config.audience,
        ttlSec: config.accessTokenTtlSec,
      });

      return new SignJWT({
        role: claims.role,
        name: claims.name,
      })
        .setProtectedHeader({ alg: 'ES256', kid: config.keyId, typ: 'JWT' })
        .setSubject(claims.sub)
        .setIssuer(claims.iss)
        .setAudience(claims.aud)
        .setIssuedAt(claims.iat)
        .setExpirationTime(claims.exp)
        .sign(privateKey);
    },
    getJwks() {
      return { keys: [jwkWithMeta] };
    },
  };
}

export async function generateEs256KeyEnv(): Promise<{
  JWT_PRIVATE_KEY: string;
  JWT_PUBLIC_KEY: string;
  JWT_KEY_ID: string;
}> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const privatePem = await exportPKCS8(privateKey);
  const publicPem = await exportSPKI(publicKey);
  const keyId = `cb-${uuidv7().slice(0, 8)}`;

  return {
    JWT_PRIVATE_KEY: Buffer.from(privatePem, 'utf8').toString('base64'),
    JWT_PUBLIC_KEY: Buffer.from(publicPem, 'utf8').toString('base64'),
    JWT_KEY_ID: keyId,
  };
}
