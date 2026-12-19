import { z } from 'zod';

export const nodeEnv = z.enum(['development', 'test', 'production']).default('development');

export const logLevel = z
  .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  .default('info');

export const port = z.coerce.number().int().min(1).max(65535);

export const postgresUrl = z
  .string()
  .url()
  .refine((val) => val.startsWith('postgres://') || val.startsWith('postgresql://'), {
    message: 'must use postgres:// or postgresql:// scheme',
  });

export const redisUrl = z
  .string()
  .url()
  .refine((val) => val.startsWith('redis://') || val.startsWith('rediss://'), {
    message: 'must use redis:// or rediss:// scheme',
  });

export function secret(minLength = 16) {
  return z.string().min(minLength, `must be at least ${minLength} characters`);
}

function formatIssue(issue: z.ZodIssue): string {
  const key = issue.path.length > 0 ? issue.path.join('.') : '<root>';

  if (issue.code === 'invalid_type' && issue.received === 'undefined') {
    return `${key}: is required`;
  }

  if (issue.code === 'invalid_enum_value') {
    const allowed = issue.options.map((opt) => `'${String(opt)}'`).join(' | ');
    return `${key}: must be one of ${allowed}`;
  }

  if (issue.code === 'invalid_type') {
    return `${key}: expected ${issue.expected}`;
  }

  // Strip any echoed input values from Zod error messages (e.g. "received '...'").
  const sanitized = issue.message.replace(/,?\s*received\s+.*/i, '');
  return `${key}: ${sanitized}`;
}

export function loadConfig<T extends z.AnyZodObject>(
  schema: T,
  env: NodeJS.ProcessEnv = process.env,
): Readonly<z.infer<T>> {
  const parsed = schema.safeParse(env);

  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => `  - ${formatIssue(issue)}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }

  return Object.freeze(parsed.data) as Readonly<z.infer<T>>;
}
