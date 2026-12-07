# Build stage
FROM node:22-slim AS builder

WORKDIR /app
ENV NPM_CONFIG_STRICT_SSL=false

# Copy package files
COPY package*.json ./
COPY packages/domain/package.json ./packages/domain/
COPY packages/testing/package.json ./packages/testing/
COPY packages/api-contracts/package.json ./packages/api-contracts/
COPY packages/ui/package.json ./packages/ui/
COPY packages/db/package.json ./packages/db/
COPY packages/eslint-config/package.json ./packages/eslint-config/
COPY apps/web/package.json ./apps/web/
COPY apps/api/package.json ./apps/api/

# Install dependencies
RUN cd apps/web && npm install --ignore-scripts

# Copy source code
COPY . .

# Build the web application
RUN npm run build:web

# Production stage
FROM node:22-slim AS runner

WORKDIR /app

ENV NODE_ENV=production

# Create non-root user
RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs

# Copy built application
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "apps/web/server.js"]