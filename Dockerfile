FROM node:22-slim

# Create app directory
WORKDIR /usr/src/app

# Install app dependencies
# A wildcard is used to ensure both package.json AND package-lock.json are copied
# where available (npm@5+)
COPY package*.json ./

RUN npm ci --omit=dev && npm cache clean --force

# Bundle app source
COPY . .

# Listen on all interfaces so the API is reachable from outside the container.
# PORT can be overridden at runtime; no secrets are required.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

EXPOSE 3000
CMD [ "node", "server.js" ]
