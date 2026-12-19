# syntax=docker/dockerfile:1
FROM node:24-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages/config/package.json ./packages/config/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/db/package.json ./packages/db/
COPY packages/http/package.json ./packages/http/
COPY packages/logger/package.json ./packages/logger/
COPY packages/redis/package.json ./packages/redis/
COPY packages/testing/package.json ./packages/testing/
COPY services/auth-service/package.json ./services/auth-service/
COPY services/gateway/package.json ./services/gateway/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter @cinebook/gateway...

FROM deps AS build
COPY packages/config/tsconfig.json ./packages/config/
COPY packages/config/src ./packages/config/src
COPY packages/http/tsconfig.json ./packages/http/
COPY packages/http/src ./packages/http/src
COPY packages/logger/tsconfig.json ./packages/logger/
COPY packages/logger/src ./packages/logger/src
COPY packages/redis/tsconfig.json ./packages/redis/
COPY packages/redis/src ./packages/redis/src
COPY services/gateway/tsconfig.json ./services/gateway/
COPY services/gateway/src ./services/gateway/src
RUN pnpm --filter @cinebook/logger --filter @cinebook/config --filter @cinebook/http --filter @cinebook/redis --filter @cinebook/gateway build
RUN pnpm deploy --filter @cinebook/gateway --prod /out

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
