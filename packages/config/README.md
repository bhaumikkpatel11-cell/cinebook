# @cinebook/config

Environment validation helper built on Zod.

## API

- `loadConfig(schema, env = process.env)` — validates `env` against a Zod object schema, returns a deeply-typed frozen object, or throws one error listing every invalid/missing key without printing raw values.
- `nodeEnv` — `'development' | 'test' | 'production'`, defaults to `'development'`.
- `logLevel` — Pino log level enum, defaults to `'info'`.
- `port` — coerced integer in `[1, 65535]`.
- `postgresUrl` — URL starting with `postgres://` or `postgresql://`.
- `redisUrl` — URL starting with `redis://` or `rediss://`.
- `secret(minLength = 16)` — string with minimum length check.
