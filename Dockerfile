FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production HEARTH_DB=/data/hearth.db
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4870
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:4870/api/session || exit 1
CMD ["node", "dist/server.js"]
