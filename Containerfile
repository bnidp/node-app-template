# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
#
# Multi-stage build, run by CI as `docker buildx build -f Containerfile .` for linux/amd64 and
# linux/arm64, each on its own kind of machine. Both base images are pinned by digest; Renovate moves tag
# and digest together. The Node.js version of the build stage must equal the one of mise.toml, and its
# major version that of the runtime (`mise run lint` checks both).

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /src
# A layer of its own, kept until the dependencies change. The lock file has their checksums, and .npmrc
# keeps them from running code here.
COPY .npmrc package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
# Only what the build needs; add a COPY here (and to .dockerignore) for files the app reads.
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN --network=none node_modules/.bin/tsc --project tsconfig.build.json && npm prune --omit=dev --offline

# distroless: Node.js without npm, no shell, no package manager; user 65532.
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/package.json ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
USER 65532:65532
# By itself Node.js takes a heap of at least 256 MiB for granted, whatever the memory limit is, and is killed
# before it collects garbage. The rest is for buffers, code and stacks.
ENTRYPOINT ["/nodejs/bin/node", "--max-old-space-size-percentage=60", "/app/dist/main.js"]
