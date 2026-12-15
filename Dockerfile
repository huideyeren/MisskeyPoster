FROM node:24-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src/ ./src/
EXPOSE 8080
USER node
CMD ["node", "src/main.mts"]
