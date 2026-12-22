# syntax=docker/dockerfile:1
#
#   build : installs from the root lockfile, builds the page, fills in the API origin
#   final : nginx serving dist with the page's security headers
#
# Build from the repository root:
#   docker build -f front/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:3000 .

FROM node:26-alpine AS build
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install --global pnpm@12.30.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY front/package.json front/package.json
RUN --mount=type=cache,id=pnpm-front,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --filter playground-kernel-front...
COPY front front
ARG VITE_API_BASE_URL=""
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN pnpm --filter playground-kernel-front build
RUN sed "s|__API_ORIGIN__|${VITE_API_BASE_URL}|" front/nginx/default.conf.template > front/nginx/default.conf

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY --from=build /app/front/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/front/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --quiet --spider http://127.0.0.1:8080/ || exit 1
