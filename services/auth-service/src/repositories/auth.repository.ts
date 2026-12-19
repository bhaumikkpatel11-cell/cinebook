import type { AuthUser } from '@cinebook/contracts/auth';
import type { Role } from '@cinebook/contracts/common';
import type { Pool, PoolClient } from '@cinebook/db';

type Queryable = Pool | PoolClient;

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export interface RefreshTokenRow {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by: string | null;
  user_agent: string | null;
  ip: string | null;
  created_at: Date;
}

export function toAuthUser(row: Pick<UserRow, 'id' | 'email' | 'name' | 'role'>): AuthUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
  };
}

export async function insertUser(
  db: Queryable,
  params: { id: string; email: string; name: string; passwordHash: string; role: Role },
): Promise<UserRow> {
  const res = await db.query<UserRow>(
    `INSERT INTO users (id, email, name, password_hash, role)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, email, name, password_hash, role, version, created_at, updated_at`,
    [params.id, params.email, params.name, params.passwordHash, params.role],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error('Failed to insert user row');
  }
  return row;
}

export async function seedUserIfMissing(
  db: Queryable,
  params: { id: string; email: string; name: string; passwordHash: string; role: Role },
): Promise<void> {
  await db.query(
    `INSERT INTO users (id, email, name, password_hash, role)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (email) DO NOTHING`,
    [params.id, params.email, params.name, params.passwordHash, params.role],
  );
}

export async function findUserByEmail(db: Queryable, email: string): Promise<UserRow | null> {
  const res = await db.query<UserRow>(
    `SELECT id, email, name, password_hash, role, version, created_at, updated_at
     FROM users
     WHERE email = $1`,
    [email],
  );
  return res.rows[0] ?? null;
}

export async function findUserById(db: Queryable, id: string): Promise<UserRow | null> {
  const res = await db.query<UserRow>(
    `SELECT id, email, name, password_hash, role, version, created_at, updated_at
     FROM users
     WHERE id = $1`,
    [id],
  );
  return res.rows[0] ?? null;
}

export async function insertRefreshToken(
  db: Queryable,
  params: {
    id: string;
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ip?: string | null;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      params.id,
      params.userId,
      params.familyId,
      params.tokenHash,
      params.expiresAt,
      params.userAgent ?? null,
      params.ip ?? null,
    ],
  );
}

export async function findRefreshTokenForUpdate(
  client: PoolClient,
  tokenHash: string,
): Promise<RefreshTokenRow | null> {
  const res = await client.query<RefreshTokenRow>(
    `SELECT id, user_id, family_id, token_hash, expires_at, revoked_at, replaced_by, user_agent, ip, created_at
     FROM refresh_tokens
     WHERE token_hash = $1
     FOR UPDATE`,
    [tokenHash],
  );
  return res.rows[0] ?? null;
}

export async function revokeRefreshTokenWithReplacement(
  client: PoolClient,
  id: string,
  replacedBy: string,
): Promise<void> {
  await client.query(
    `UPDATE refresh_tokens
     SET revoked_at = now(), replaced_by = $2
     WHERE id = $1`,
    [id, replacedBy],
  );
}

export async function revokeRefreshFamily(db: Queryable, familyId: string): Promise<void> {
  await db.query(
    `UPDATE refresh_tokens
     SET revoked_at = now()
     WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId],
  );
}

export async function revokeFamilyByTokenHash(db: Queryable, tokenHash: string): Promise<void> {
  await db.query(
    `UPDATE refresh_tokens
     SET revoked_at = now()
     WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)
       AND revoked_at IS NULL`,
    [tokenHash],
  );
}
