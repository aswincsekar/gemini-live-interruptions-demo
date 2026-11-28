# Build stage: bundle the browser client and the Node server.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
# The run stage uses the node user. Source files can arrive as mode 600, so make them readable.
RUN chmod -R a+rX dist public

# Run stage: the server bundle has no npm dependencies.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
