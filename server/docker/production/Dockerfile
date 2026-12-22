# syntax=docker/dockerfile:1
#
#   dependencies-all : every dependency, installed once
#   builder          : nest build
#   dependencies-prod: production dependencies only
#   runner           : dist, public, resources and production dependencies
#
# Build from the repository root: docker build -f server/docker/production/Dockerfile .

FROM node:26-bookworm-slim AS dependencies-all
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install --global pnpm@12.30.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY scripts/prepare scripts/prepare
COPY server/package.json server/package.json
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter playground-kernel-server...

FROM dependencies-all AS builder
COPY server server
RUN pnpm --filter playground-kernel-server build

FROM node:26-bookworm-slim AS dependencies-prod
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install --global pnpm@12.30.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/package.json
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts --filter playground-kernel-server...

FROM node:26-bookworm-slim AS runner
ENV NODE_ENV=production
WORKDIR /app
WORKDIR /app/server
COPY --from=dependencies-prod --chown=node:node /app/node_modules /app/node_modules
COPY --from=dependencies-prod --chown=node:node /app/server/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/server/dist ./dist
COPY --chown=node:node server/package.json ./
COPY --chown=node:node server/public ./public
COPY --chown=node:node server/resources ./resources
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["resources/script/start"]
