FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY services/ai-worker/package.json services/ai-worker/tsconfig.json ./services/ai-worker/
COPY services/api/package.json services/api/tsconfig.json ./services/api/

RUN pnpm install --filter @mirro/api... --frozen-lockfile=false

COPY packages/shared/src ./packages/shared/src
COPY services/ai-worker/src ./services/ai-worker/src
COPY services/api/src ./services/api/src

RUN pnpm --filter @mirro/shared build && pnpm --filter @mirro/ai-worker build && pnpm --filter @mirro/api build

ENV NODE_ENV=production
EXPOSE 3001
CMD ["node", "services/api/dist/index.js"]
