import { describe, expect, it } from 'vitest';
import { buildDatabaseUrl } from './index.js';

describe('@cinebook/testing', () => {
  it('replaces database name in connection URL while preserving credentials and query', () => {
    const result = buildDatabaseUrl(
      'postgresql://user:pass@localhost:5432/postgres?sslmode=disable',
      'test_abc123',
    );
    expect(result).toBe('postgresql://user:pass@localhost:5432/test_abc123?sslmode=disable');
  });
});
