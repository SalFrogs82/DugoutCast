# syntax=docker/dockerfile:1
# One image, two Railway services: api (`node src/main-api.ts`, also serves web/dist) and worker
# (`node src/main-worker.ts`, 50 GB volume at ${DATA_DIR}). Build from modernized/dugoutcast-reimagined/:
#
#   docker build -f server/Dockerfile \
#     --build-arg FFMPEG_URL=<FFmpeg 9.0.2 static linux-amd64 tarball> \
#     --build-arg FFMPEG_SHA256=<its sha256> .
#
# The base image is pinned by digest (node:26-trixie-slim index digest from Docker Hub, pushed 2026-12-01).
# FFmpeg has no default URL or checksum on purpose: the build fails until both are supplied and verified.
# Migrations run as the Railway pre-deploy command: `npm run db:migrate`.

ARG NODE_IMAGE=node:26-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389

FROM ${NODE_IMAGE} AS ffmpeg
ARG FFMPEG_URL
ARG FFMPEG_SHA256
RUN if [ -z "$FFMPEG_URL" ] || [ -z "$FFMPEG_SHA256" ]; then \
      echo "FFMPEG_URL and FFMPEG_SHA256 (FFmpeg 9.0.2 static build) are required build args" >&2; exit 1; \
    fi
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL "$FFMPEG_URL" -o /tmp/ffmpeg.tar.xz \
 && echo "$FFMPEG_SHA256  /tmp/ffmpeg.tar.xz" | sha256sum -c - \
 && mkdir -p /tmp/ff && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp/ff \
 && install -m 0755 "$(find /tmp/ff -type f -name ffmpeg | head -n1)" /usr/local/bin/ffmpeg \
 && install -m 0755 "$(find /tmp/ff -type f -name ffprobe | head -n1)" /usr/local/bin/ffprobe \
 && /usr/local/bin/ffmpeg -version | head -n1 | grep -q "version 9.0.2"

FROM ${NODE_IMAGE} AS web
# npm workspace: one lockfile at the root; every workspace's package.json must be present for `npm ci`.
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci -w web
COPY web/ web/
RUN npm run build -w web

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev -w server && npm cache clean --force
WORKDIR /app/server
COPY server/src ./src
COPY server/scripts ./scripts
COPY --from=ffmpeg /usr/local/bin/ffmpeg /usr/local/bin/ffprobe /usr/local/bin/
COPY --from=web /app/web/dist /app/web/dist
USER node
EXPOSE 3000
CMD ["node", "src/main-api.ts"]
