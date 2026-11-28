# Base OS: Debian 12 (Bookworm) via node:22-bookworm-slim
FROM node:22-bookworm-slim AS builder

RUN npm install -g pnpm@12.23.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/mcp-servers/analytics/package.json ./apps/mcp-servers/analytics/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/tsconfig/package.json ./packages/tsconfig/

RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --no-frozen-lockfile

COPY packages/tsconfig ./packages/tsconfig
COPY packages/contracts ./packages/contracts
COPY packages/database ./packages/database
COPY apps/mcp-servers/analytics ./apps/mcp-servers/analytics

RUN pnpm --filter @ridemind/contracts build \
    && pnpm --filter @ridemind/database exec prisma generate \
    && pnpm --filter @ridemind/database build \
    && pnpm --filter @ridemind/mcp-analytics build

# Runner stage (Debian 12 Bookworm)
FROM node:22-bookworm-slim AS runner

RUN apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Check-Date=false update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@12.23.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/mcp-servers/analytics/package.json ./apps/mcp-servers/analytics/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/tsconfig/package.json ./packages/tsconfig/

RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --prod --no-frozen-lockfile

COPY --from=builder /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder /app/packages/database/dist ./packages/database/dist
COPY --from=builder /app/packages/database/prisma ./packages/database/prisma
COPY --from=builder /app/apps/mcp-servers/analytics/dist ./apps/mcp-servers/analytics/dist

RUN chown -R node:node /app
USER node

WORKDIR /app/apps/mcp-servers/analytics
EXPOSE 3002

CMD ["node", "dist/main.js"]
