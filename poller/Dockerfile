FROM node:24-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY main.mts oauth.mts ./
USER node
CMD ["node", "main.mts"]
