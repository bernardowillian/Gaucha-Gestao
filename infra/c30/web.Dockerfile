# Compila o frontend da C30 sem depender de Node no host. Usado somente por update.py.
# Recebe apenas valores públicos. COPY explícito: nenhum .env do checkout entra no bundle.
FROM docker.io/library/node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root=false
COPY apps/web/index.html apps/web/tsconfig.json apps/web/vite.config.ts apps/web/
COPY apps/web/public apps/web/public
COPY apps/web/src apps/web/src
COPY scripts/verify-build.mjs scripts/
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ARG VITE_GG_IDENTITY_ENABLED
RUN npm run build -w apps/web && node scripts/verify-build.mjs
