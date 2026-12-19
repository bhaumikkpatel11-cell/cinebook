# @cinebook/contracts

Shared Zod schemas and TypeScript types exposed via subpath imports (`@cinebook/contracts/<domain>`).

## Extending this package

Do not add a barrel `index.ts`. Later phases add new files directly under `src/<domain>.ts` (for example `src/auth.ts`, `src/catalog.ts`, `src/events.ts`), which are automatically exported by the `"./*"` subpath rule in `package.json`.

## Modules

- `@cinebook/contracts/common` — `Role`, `uuid`, `isoDateTime`, `paise`, `ErrorResponse`, `cursorPage(itemSchema)`.
