#!/bin/sh
# Starts as root only to make sure the app user owns its data and backup folders (bind mounts and files copied in
# with "docker cp" arrive owned by root), then runs the app as the unprivileged user "sixds" (uid 10001).
set -e
for d in /data /backups; do
  mkdir -p "$d"
  chown -R 10001:10001 "$d" 2>/dev/null || echo "warning: cannot change owner of $d; the app may not be able to write there" >&2
done
exec setpriv --reuid=10001 --regid=10001 --clear-groups "$@"
