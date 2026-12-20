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
COPY packages/events/package.json ./packages/events/
COPY packages/http/package.json ./packages/http/
COPY packages/logger/package.json ./packages/logger/
COPY packages/redis/package.json ./packages/redis/
COPY packages/testing/package.json ./packages/testing/
COPY services/auth-service/package.json ./services/auth-service/
COPY services/gateway/package.json ./services/gateway/
COPY services/catalog-service/package.json ./services/catalog-service/
COPY services/booking-service/package.json ./services/booking-service/
COPY services/payment-service/package.json ./services/payment-service/
COPY services/mock-payment-provider/package.json ./services/mock-payment-provider/
COPY services/notification-service/package.json ./services/notification-service/
COPY apps/web/package.json ./apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter @cinebook/mock-payment-provider...

FROM deps AS build
COPY packages ./packages
COPY services/mock-payment-provider ./services/mock-payment-provider
RUN pnpm --filter @cinebook/mock-payment-provider... build
RUN pnpm deploy --filter @cinebook/mock-payment-provider --prod /out

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4005
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4005/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
