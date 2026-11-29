# Base OS: Debian 12 (Bookworm) via node:22-bookworm-slim
FROM node:22-bookworm-slim

RUN apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Check-Date=false update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@12.23.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY apps/agent-worker/package.json ./apps/agent-worker/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/observability/package.json ./packages/observability/
COPY packages/tsconfig/package.json ./packages/tsconfig/

# Install all deps so Prisma CLI is retained in the final layer for migrate deploy
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --no-frozen-lockfile

COPY packages/tsconfig ./packages/tsconfig
COPY packages/database ./packages/database
COPY data/seeds/synthetic_25k.csv ./data/seeds/synthetic_25k.csv

RUN pnpm --filter @ridemind/database exec prisma generate \
    && pnpm --filter @ridemind/database build

WORKDIR /app/packages/database

CMD ["sh", "-c", "pnpm prisma migrate deploy && pnpm db:seed"]
