import { randomBytes } from 'node:crypto';
import type { AuthResponse, AuthUser, LoginBody, SignupBody } from '@cinebook/contracts/auth';
import { isUniqueViolation, withTransaction, type Pool } from '@cinebook/db';
import { conflict, notFound, unauthorized } from '@cinebook/http';
import { uuidv7 } from 'uuidv7';
import {
  generateRefreshToken,
  hashPassword,
  hashRefreshToken,
  verifyPassword,
} from '../lib/crypto.js';
import type { JwtSigner } from '../lib/jwt.js';
import {
  findRefreshTokenForUpdate,
  findUserByEmail,
  findUserById,
  insertRefreshToken,
  insertUser,
  revokeFamilyByTokenHash,
  revokeRefreshFamily,
  revokeRefreshTokenWithReplacement,
  seedUserIfMissing,
  toAuthUser,
} from '../repositories/auth.repository.js';

export interface SessionMeta {
  userAgent?: string | null;
  ip?: string | null;
}

export interface AuthSessionResult {
  response: AuthResponse;
  refreshToken: string;
}

export interface AuthServiceDeps {
  pool: Pool;
  jwtSigner: JwtSigner;
  refreshTokenTtlDays: number;
}

export async function createAuthService(deps: AuthServiceDeps) {
  const { pool, jwtSigner, refreshTokenTtlDays } = deps;
  const dummyPasswordHash = await hashPassword(randomBytes(32).toString('hex'));

  function computeRefreshExpiry(): Date {
    return new Date(Date.now() + refreshTokenTtlDays * 24 * 60 * 60 * 1000);
  }

  async function issueSession(user: AuthUser, meta: SessionMeta): Promise<AuthSessionResult> {
    const rawRefreshToken = generateRefreshToken();
    const tokenHash = hashRefreshToken(rawRefreshToken);
    const familyId = uuidv7();
    const tokenId = uuidv7();

    await insertRefreshToken(pool, {
      id: tokenId,
      userId: user.id,
      familyId,
      tokenHash,
      expiresAt: computeRefreshExpiry(),
      userAgent: meta.userAgent ?? null,
      ip: meta.ip ?? null,
    });

    const accessToken = await jwtSigner.signAccessToken(user);

    return {
      response: {
        user,
        accessToken,
        expiresIn: jwtSigner.accessTokenTtlSec,
      },
      refreshToken: rawRefreshToken,
    };
  }

  async function signup(body: SignupBody, meta: SessionMeta): Promise<AuthSessionResult> {
    const passwordHash = await hashPassword(body.password);
    const id = uuidv7();

    let user: AuthUser;
    try {
      const row = await insertUser(pool, {
        id,
        email: body.email,
        name: body.name,
        passwordHash,
        role: 'USER',
      });
      user = toAuthUser(row);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw err;
    }

    return issueSession(user, meta);
  }

  async function login(body: LoginBody, meta: SessionMeta): Promise<AuthSessionResult> {
    const userRow = await findUserByEmail(pool, body.email);
    const hashToCheck = userRow ? userRow.password_hash : dummyPasswordHash;
    const valid = await verifyPassword(hashToCheck, body.password);

    if (!userRow || !valid) {
      throw unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');
    }

    return issueSession(toAuthUser(userRow), meta);
  }

  async function refresh(rawRefreshToken: string | undefined, meta: SessionMeta) {
    if (!rawRefreshToken) {
      return { kind: 'invalid' as const };
    }

    const tokenHash = hashRefreshToken(rawRefreshToken);

    // Return a result union instead of throwing inside the transaction so that
    // family revocation commits before we send 401 REFRESH_REUSED.
    const txResult = await withTransaction(pool, async (client) => {
      const row = await findRefreshTokenForUpdate(client, tokenHash);
      if (!row) {
        return { kind: 'invalid' as const };
      }

      if (row.revoked_at !== null) {
        await revokeRefreshFamily(client, row.family_id);
        return { kind: 'reused' as const };
      }

      if (row.expires_at.getTime() <= Date.now()) {
        return { kind: 'invalid' as const };
      }

      const userRow = await findUserById(client, row.user_id);
      if (!userRow) {
        await revokeRefreshFamily(client, row.family_id);
        return { kind: 'invalid' as const };
      }

      const nextRawToken = generateRefreshToken();
      const nextHash = hashRefreshToken(nextRawToken);
      const nextId = uuidv7();

      await insertRefreshToken(client, {
        id: nextId,
        userId: row.user_id,
        familyId: row.family_id,
        tokenHash: nextHash,
        expiresAt: computeRefreshExpiry(),
        userAgent: meta.userAgent ?? null,
        ip: meta.ip ?? null,
      });

      await revokeRefreshTokenWithReplacement(client, row.id, nextId);

      return {
        kind: 'ok' as const,
        user: toAuthUser(userRow),
        refreshToken: nextRawToken,
      };
    });

    if (txResult.kind !== 'ok') {
      return txResult;
    }

    const accessToken = await jwtSigner.signAccessToken(txResult.user);
    return {
      kind: 'ok' as const,
      response: {
        user: txResult.user,
        accessToken,
        expiresIn: jwtSigner.accessTokenTtlSec,
      },
      refreshToken: txResult.refreshToken,
    };
  }

  async function logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) return;
    const tokenHash = hashRefreshToken(rawRefreshToken);
    await revokeFamilyByTokenHash(pool, tokenHash);
  }

  async function getUserById(id: string): Promise<AuthUser> {
    const row = await findUserById(pool, id);
    if (!row) {
      throw notFound('USER_NOT_FOUND', 'User not found');
    }
    return toAuthUser(row);
  }

  async function seedUsers(params: {
    adminEmail: string;
    adminPassword: string;
    demoEmail: string;
    demoPassword: string;
  }): Promise<void> {
    const [adminHash, demoHash] = await Promise.all([
      hashPassword(params.adminPassword),
      hashPassword(params.demoPassword),
    ]);

    await seedUserIfMissing(pool, {
      id: uuidv7(),
      email: params.adminEmail,
      name: 'CineBook Admin',
      passwordHash: adminHash,
      role: 'ADMIN',
    });

    await seedUserIfMissing(pool, {
      id: uuidv7(),
      email: params.demoEmail,
      name: 'Demo User',
      passwordHash: demoHash,
      role: 'USER',
    });
  }

  return {
    signup,
    login,
    refresh,
    logout,
    getUserById,
    seedUsers,
    getJwks: () => jwtSigner.getJwks(),
  };
}

export type AuthService = Awaited<ReturnType<typeof createAuthService>>;
