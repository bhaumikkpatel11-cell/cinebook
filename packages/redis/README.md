# @cinebook/redis

`ioredis` connection factory, readiness check, and typed Lua script helper.

## API

- `createRedis(url, { name, logger? })` — creates an `ioredis` client with `lazyConnect: false`, bounded backoff retries, and safe error logging.
- `checkRedis(client)` — readiness check (`PING` === `'PONG'`).
- `defineScript(client, name, lua, numKeys)` — registers a Lua script via `defineCommand` and returns a typed async wrapper.
