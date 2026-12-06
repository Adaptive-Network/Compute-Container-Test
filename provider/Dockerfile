# Mock script provider. Installs its own dependencies inside the image, so it doesn't depend on the host's
# node_modules (pnpm's links and Windows junctions don't resolve inside a Linux container).
FROM node:24-alpine
# Corepack ships with Node 24 and provides the pnpm version pinned in package.json ("packageManager").
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app/provider
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY index.ts sign.ts ./
EXPOSE 8787
CMD ["node", "index.ts"]
