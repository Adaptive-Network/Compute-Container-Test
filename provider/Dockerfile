# Mock script provider. Installs its own dependencies inside the image, so it doesn't depend on the host's
# node_modules (pnpm's links and Windows junctions don't resolve inside a Linux container).
FROM node:24-alpine
WORKDIR /app/provider
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY index.ts sign.ts ./
EXPOSE 8787
CMD ["node", "index.ts"]
