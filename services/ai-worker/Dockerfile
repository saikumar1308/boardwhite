FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY services/ai-worker/package.json services/ai-worker/tsconfig.json ./services/ai-worker/

RUN pnpm install --filter @mirro/ai-worker... --frozen-lockfile=false

COPY packages/shared/src ./packages/shared/src
COPY services/ai-worker/src ./services/ai-worker/src

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/ai-worker build

ENV NODE_ENV=production
CMD ["node", "services/ai-worker/dist/index.js"]
