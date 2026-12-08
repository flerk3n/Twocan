# Self-hosted signal server (D-044). Build from the repo root:
#   docker build -f infra/signal/Dockerfile -t twocan-signal .
FROM node:22-slim AS build
WORKDIR /repo
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@twocan/signal..." \
 && pnpm --filter @twocan/signal build

# Distroless: no shell, no package manager, runs as a non-root user.
FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY --from=build /repo/apps/signal/dist/main.mjs ./main.mjs
ENV NODE_ENV=production PORT=8788 HOST=0.0.0.0
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=3s CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8788)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["main.mjs"]
