# syntax=docker/dockerfile:1

ARG NODE_VERSION=22

# ---------------------------------------------------------------- Build
FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ---------------------------------------------------------------- Runtime
FROM node:${NODE_VERSION}-alpine
ARG PORT=5000
ENV NODE_ENV=production \
    PORT=${PORT} \
    IRD_DATA_DIR=/app/data
WORKDIR /app

COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
RUN mkdir -p /app/data && chown node:node /app/data

USER node
VOLUME ["/app/data"]
EXPOSE ${PORT}

# Reads PORT at run time, so it stays correct if PORT is overridden
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# node is PID 1 and handles SIGTERM itself, finishing in-flight IRD posts before exit
CMD ["node", "dist/index.js"]
