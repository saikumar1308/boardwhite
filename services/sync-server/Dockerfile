FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY services/sync-server/package.json services/sync-server/tsconfig.json ./services/sync-server/

RUN pnpm install --filter @mirro/sync-server... --frozen-lockfile=false

COPY packages/shared/src ./packages/shared/src
COPY services/sync-server/src ./services/sync-server/src

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/sync-server build

ENV NODE_ENV=production
EXPOSE 3002
CMD ["node", "services/sync-server/dist/index.js"]
