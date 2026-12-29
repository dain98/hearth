#!/bin/sh
set -e
# Volumes and bind mounts often belong to root. Take over the data folder, then run as an ordinary user.
if [ "$(id -u)" = 0 ]; then
  data="${RAILWAY_VOLUME_MOUNT_PATH:-$(dirname "$HEARTH_DB")}"
  mkdir -p "$data"
  chown -R node:node "$data"
  exec su-exec node "$@"
fi
exec "$@"
