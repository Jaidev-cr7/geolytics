FROM node:20-alpine AS builder
WORKDIR /app

RUN apk add --no-cache openssl

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/

RUN npm install --no-audit --no-fund --fetch-retries=5 --workspace=@geolytics/shared --workspace=@geolytics/api --include-workspace-root

COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN npm run build -w @geolytics/shared
RUN npx --workspace=@geolytics/api prisma generate
RUN npx --workspace=@geolytics/api prisma --version
RUN npm run build -w @geolytics/api

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache openssl \
    && addgroup -S app && adduser -S app -G app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/prisma ./apps/api/prisma

RUN chown -R app:app /app/node_modules/@prisma/engines /app/node_modules/.prisma

USER app
WORKDIR /app/apps/api
EXPOSE 4000
CMD ["sh", "-c", "/app/node_modules/.bin/prisma migrate deploy && node dist/server.js"]
