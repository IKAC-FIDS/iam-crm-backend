FROM node:20-bookworm-slim AS base

ARG DEBIAN_MIRROR=https://ftp.fau.de/debian
ARG DEBIAN_SECURITY_MIRROR=https://mirror.netcologne.de/debian-security

# The slim image may lack a system CA bundle. Use Node's roots only for APT bootstrap.
RUN set -eu; \
    node -e 'for (const mirror of process.argv.slice(1)) { \
      const url = new URL(mirror); \
      if (!mirror.startsWith("https://") || /\s/.test(mirror) || !url.hostname \
        || url.username || url.password || url.search || url.hash) { \
        throw new Error("Debian mirrors must be HTTPS URLs without credentials, whitespace, query or fragment"); \
      } \
    }' "$DEBIAN_MIRROR" "$DEBIAN_SECURITY_MIRROR"; \
    sources=/etc/apt/sources.list.d/debian.sources; \
    keyring=/usr/share/keyrings/debian-archive-keyring.gpg; \
    test -s "$sources"; \
    test -s "$keyring"; \
    printf 'Types: deb\nURIs: %s\nSuites: bookworm bookworm-updates\nComponents: main\nSigned-By: %s\n\nTypes: deb\nURIs: %s\nSuites: bookworm-security\nComponents: main\nSigned-By: %s\n' \
        "$DEBIAN_MIRROR" "$keyring" "$DEBIAN_SECURITY_MIRROR" "$keyring" > "$sources"; \
    bootstrap_ca="$(mktemp /tmp/debian-bootstrap-ca.XXXXXX)"; \
    node -e 'process.stdout.write(require("tls").rootCertificates.join("\n") + "\n")' > "$bootstrap_ca"; \
    test -s "$bootstrap_ca"; \
    chmod 0644 "$bootstrap_ca"; \
    apt_bootstrap() { \
        apt-get -o "Acquire::https::CAInfo=$bootstrap_ca" \
            -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 \
            -o Acquire::Retries=1 "$@"; \
    }; \
    apt_bootstrap update --error-on=any; \
    DEBIAN_FRONTEND=noninteractive apt_bootstrap install -y --no-install-recommends openssl ca-certificates; \
    test -s /etc/ssl/certs/ca-certificates.crt; \
    rm -f "$bootstrap_ca"; \
    rm -rf /var/lib/apt/lists/*

FROM base AS builder

WORKDIR /app

ARG NPM_CONFIG_REGISTRY=https://package-mirror.liara.ir/repository/npm/
ENV NPM_CONFIG_REGISTRY=${NPM_CONFIG_REGISTRY}
ENV NPM_CONFIG_REPLACE_REGISTRY_HOST=always

COPY package*.json ./

RUN npm config get registry
RUN npm config get replace-registry-host
RUN npm ci --no-audit --no-fund \
    || NPM_CONFIG_REGISTRY=https://registry.npmjs.org/ \
       NPM_CONFIG_REPLACE_REGISTRY_HOST=never \
       npm ci --no-audit --no-fund

COPY prisma ./prisma
RUN npx prisma generate

COPY . .
RUN npm run build
RUN npm prune --omit=dev --no-audit --no-fund


FROM base AS runtime

WORKDIR /app

ENV NODE_ENV=production

COPY package*.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/tools/rls ./tools/rls
COPY --from=builder /app/node_modules ./node_modules

EXPOSE 3000

CMD ["sh", "-c", "DATABASE_URL=\"$MIGRATION_DATABASE_URL\" npx prisma migrate deploy && node dist/src/main.js"]
