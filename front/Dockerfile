FROM node:26-alpine AS build
RUN npm install --global pnpm@12.30.1
WORKDIR /app
COPY package.json pnpm-lock.yaml* ./
RUN pnpm install --ignore-workspace
COPY . .
ARG VITE_API_BASE_URL=""
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN pnpm exec tsc -b && pnpm exec vite build
RUN sed "s|__API_ORIGIN__|${VITE_API_BASE_URL}|" nginx/default.conf.template > nginx/default.conf

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY --from=build /app/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --quiet --spider http://127.0.0.1:8080/ || exit 1
