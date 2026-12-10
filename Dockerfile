# The API and the demo page. The Chroma server is a separate container
# (see docker-compose.yml). Secrets are NOT copied into this image:
# they are passed in at run time from your .env file.

FROM node:20-bookworm-slim

WORKDIR /app

# Install production dependencies first so later code edits reuse this layer.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY data/documents ./data/documents

# The app writes the audit log and the indexing files here. Owned by the
# unprivileged user the server runs as.
RUN mkdir -p data/processed logs && chown -R node:node /app

USER node

ENV PORT=3000
EXPOSE 3000

# Waits for Chroma, indexes the documents the first time, then starts the API.
CMD ["node", "scripts/docker-entrypoint.js"]
