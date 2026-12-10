# Build context: repo root.  docker compose -p raah build office
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/office/package.json apps/office/
RUN pnpm install --frozen-lockfile --filter @raah/office
COPY apps/office apps/office
RUN pnpm --filter @raah/office build && pnpm --filter @raah/office deploy --prod /out

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=4300 HOST=0.0.0.0
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /out/public ./public
COPY --from=build /out/migrations ./migrations
USER node
EXPOSE 4300
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:4300/healthz || exit 1
CMD ["node", "dist/server.js"]
