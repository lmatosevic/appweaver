## 1. Install dependencies, build the application, and keep the production dependencies
FROM node:24.22.1-alpine AS build

# Install tools for building the native modules
RUN apk add --no-cache build-base python3 make gcc

# Create app directory
WORKDIR /usr/app

# Copy project files
COPY . .

# Install NPM dependencies
RUN npm ci

# Build project
RUN npm run build

# Remove the development dependencies, keeping the production ones built above
RUN npm prune --omit=dev


## 2. Setup server environment, copy build output and start the application script
FROM node:24.22.1-alpine AS deploy

# Run in the production environment unless the container sets NODE_ENV itself
ENV NODE_ENV=prod

# The version the image is released as (--build-arg APP_VERSION=1.2.3), the one of package.json when not set
ARG APP_VERSION
ENV APP_VERSION=${APP_VERSION}

# Install FFmpeg, which transcodes the uploaded audio and videos
RUN apk add --no-cache ffmpeg

# Create app directory
WORKDIR /usr/app

# Copy NPM package and the production dependencies
COPY --from=build /usr/app/package*.json /usr/app/
COPY --from=build /usr/app/node_modules /usr/app/node_modules

# Copy build files
COPY --from=build /usr/app/dist /usr/app/dist

# Copy public static files
COPY --from=build /usr/app/public /usr/app/public

# Copy templates and translation files
COPY --from=build /usr/app/templates /usr/app/templates
COPY --from=build /usr/app/locales /usr/app/locales

# Copy Prisma config, database migrations, and schema file
COPY --from=build /usr/app/prisma.config.ts /usr/app/prisma.config.ts
COPY --from=build /usr/app/database/migrations /usr/app/database/migrations
COPY --from=build /usr/app/database/sql /usr/app/database/sql
COPY --from=build /usr/app/database/schema.prisma /usr/app/database/schema.prisma

# Copy config file/s
COPY --from=build /usr/app/appweaver.* /usr/app/

# Copy start script
COPY --from=build /usr/app/start.sh /usr/app/start.sh

# Make start script executable
RUN chmod +x /usr/app/start.sh

# Create storage and logs directories, writable by the application user
RUN mkdir storage logs && chown node:node storage logs

# Create the directory of the SQLite database, writable by the application user
RUN mkdir data && chown node:node data

# Run the application as an unprivileged user
USER node

# Start container
ENTRYPOINT ["/usr/app/start.sh"]
