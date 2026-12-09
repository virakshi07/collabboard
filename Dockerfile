FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci --omit=dev

COPY server ./server

ENV NODE_ENV=production

EXPOSE 3001

USER node

CMD ["node", "server/index.js"]