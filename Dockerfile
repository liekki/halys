# Builds the site and serves it with nginx, beside a small Node service that makes link previews for shared
# battles (see server/). Deployed to Dokku; see README.md.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:stable-alpine
RUN apk add --no-cache nodejs
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
COPY --from=build /app/dist-server /srv/share
# The one package the service needs, as locked in package-lock.json.
COPY --from=build /app/node_modules/@napi-rs /srv/share/node_modules/@napi-rs
# Runs before nginx starts (see the nginx image's entrypoint).
COPY server/start.sh /docker-entrypoint.d/50-share.sh
EXPOSE 80
