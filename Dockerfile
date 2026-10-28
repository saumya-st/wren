# Wren in one image: the API, the delivery worker and the built dashboard.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY verify/package.json verify/
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY verify/package.json verify/
RUN npm ci --omit=dev && npm cache clean --force
COPY server/ server/
COPY --from=build /app/web/dist web/dist
# Only used when DATABASE_URL is unset: the embedded database lives here.
RUN mkdir .data && chown node:node .data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/src/main.ts"]
