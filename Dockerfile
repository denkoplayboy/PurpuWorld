# 1) Сборка фронтенда
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# 2) Сервер: отдаёт dist/ и хранит счётчик в /data (постоянный том fly.io)
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
COPY server.mjs ./
COPY shared ./shared
COPY --from=build /app/dist ./dist
EXPOSE 8080
CMD ["node", "server.mjs"]
