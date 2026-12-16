FROM node:22-alpine
WORKDIR /app
COPY server.mjs index.mjs ./
ENV SHOREKEEPER_LIBRARY_DIR=/library
ENV SHOREKEEPER_DATA_DIR=/data
ENV SHOREKEEPER_PORT=7842
EXPOSE 7842
CMD ["node", "index.mjs"]
