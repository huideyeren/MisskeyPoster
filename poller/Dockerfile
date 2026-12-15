FROM node:24-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY main.mts oauth.mts server.mts images.mts misskey.mts ./
EXPOSE 8080
USER node
CMD ["node", "main.mts"]
