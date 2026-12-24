#!/bin/sh
# Keeps the service for link previews running beside nginx. It has no rights of its own to anything.
while :; do
  su -s /bin/sh nginx -c 'exec node --max-old-space-size=64 /srv/share/main.js /usr/share/nginx/html'
  sleep 2
done &
