# Base OS: Debian 12 (Bookworm) via node:22-bookworm-slim
FROM node:22-bookworm-slim AS builder

RUN npm install -g pnpm@12.23.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY apps/agent-worker/package.json ./apps/agent-worker/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/observability/package.json ./packages/observability/
COPY packages/tsconfig/package.json ./packages/tsconfig/

RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --no-frozen-lockfile

COPY packages/tsconfig ./packages/tsconfig
COPY packages/contracts ./packages/contracts
COPY packages/database ./packages/database
COPY packages/observability ./packages/observability
COPY apps/agent-worker ./apps/agent-worker

RUN pnpm --filter @ridemind/contracts build \
    && pnpm --filter @ridemind/observability build \
    && pnpm --filter @ridemind/database exec prisma generate \
    && pnpm --filter @ridemind/database build \
    && PATH="/app/apps/api/node_modules/.bin:${PATH}" pnpm --filter agent-worker build

# Runner stage (Debian 12 Bookworm)
FROM node:22-bookworm-slim AS runner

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

RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --prod --no-frozen-lockfile

COPY --from=builder /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder /app/packages/observability/dist ./packages/observability/dist
COPY --from=builder /app/packages/database/dist ./packages/database/dist
COPY --from=builder /app/packages/database/prisma ./packages/database/prisma
COPY --from=builder /app/apps/agent-worker/dist ./apps/agent-worker/dist

# Copy generated Prisma client into production @prisma/client store
COPY --from=builder /app/node_modules/.pnpm/@prisma+client@6.0.1_prisma@6.0.1/node_modules/.prisma /tmp/.prisma
RUN PRISMA_CLIENT_DIR=$(find /app/node_modules/.pnpm -maxdepth 1 -type d -name "@prisma+client@*" | head -n 1) \
    && rm -rf "${PRISMA_CLIENT_DIR}/node_modules/.prisma" \
    && cp -r /tmp/.prisma "${PRISMA_CLIENT_DIR}/node_modules/.prisma" \
    && rm -rf /tmp/.prisma

RUN chown -R node:node /app
USER node

WORKDIR /app/apps/agent-worker

CMD ["node", "dist/main"]
