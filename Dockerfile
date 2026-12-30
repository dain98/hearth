# The build only makes JavaScript, so it runs natively whatever the target is.
FROM --platform=$BUILDPLATFORM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
# The server's packages are bundled into one file, so their licenses are kept beside it. Vite does this for the site.
RUN for p in $(node -p 'Object.keys(require("./package.json").dependencies).join(" ")'); do printf '\n## %s\n\n' "$p"; cat "node_modules/$p/LICENSE"; done > dist/licenses.md

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production HEARTH_DB=/data/hearth.db
RUN apk add --no-cache su-exec
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json /app/LICENSE ./
COPY docker-entrypoint.sh /usr/local/bin/
EXPOSE 4870
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT:-4870}/api/session" || exit 1
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
