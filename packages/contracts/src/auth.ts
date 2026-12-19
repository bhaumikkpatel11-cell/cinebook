import { z } from 'zod';
import { Role, uuid } from './common.js';

export const SignupBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(100),
});
export type SignupBody = z.infer<typeof SignupBody>;

export const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1, 'Password is required').max(128),
});
export type LoginBody = z.infer<typeof LoginBody>;

export const AuthUser = z.object({
  id: uuid,
  email: z.string().email(),
  name: z.string(),
  role: Role,
});
export type AuthUser = z.infer<typeof AuthUser>;

export const AuthResponse = z.object({
  user: AuthUser,
  accessToken: z.string().min(1),
  expiresIn: z.number().int().positive(),
});
export type AuthResponse = z.infer<typeof AuthResponse>;

export const AccessTokenClaims = z.object({
  sub: uuid,
  role: Role,
  name: z.string(),
  iss: z.string().min(1),
  aud: z.string().min(1),
  iat: z.number().int(),
  exp: z.number().int(),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;
