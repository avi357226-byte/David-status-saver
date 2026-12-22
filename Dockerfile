FROM node:20-alpine
WORKDIR /app
COPY server.js package.json ./
ENV NODE_ENV=production
ENV PORT=8080
ENV DATA_DIR=/data
VOLUME /data
EXPOSE 8080
CMD ["node", "server.js"]
