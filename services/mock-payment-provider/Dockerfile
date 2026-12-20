# syntax=docker/dockerfile:1
FROM node:24-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app

FROM base AS prune
RUN --mount=type=cache,id=npm-cache,target=/root/.npm npm install -g turbo@2.11.17
COPY . .
RUN turbo prune @cinebook/mock-payment-provider --docker

FROM base AS deps
COPY --from=prune /app/out/json/ .
COPY --from=prune /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

FROM deps AS build
COPY --from=prune /app/out/full/ .
COPY tsconfig.base.json ./tsconfig.base.json
RUN ./node_modules/.bin/turbo run build --concurrency=1 --filter=@cinebook/mock-payment-provider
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
