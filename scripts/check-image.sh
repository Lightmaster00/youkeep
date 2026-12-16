#!/bin/sh
# Starts a built image on an empty data folder, as a first install does, and
# checks that it answers, opens its database and restarts on it.
# Usage: check-image.sh <image>
set -eu

IMAGE=${1:?usage: check-image.sh <image>}
NAME="youkeep-check-$$"
VOLUME="$NAME-data"
PORT=${CHECK_PORT:-3999}
URL="http://127.0.0.1:$PORT"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- container log" >&2
    docker logs --tail 100 "$NAME" >&2 || true
  fi
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

wait_ready() {
  i=0
  until curl -fsS "$URL/api/auth/setup-status" 2>/dev/null; do
    i=$((i + 1))
    if [ "$i" -ge 60 ] || [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" != "true" ]; then
      echo "The image did not start." >&2
      exit 1
    fi
    sleep 1
  done
  echo
}

docker run -d --name "$NAME" -p "127.0.0.1:$PORT:3000" -v "$VOLUME:/app/data" "$IMAGE" >/dev/null
wait_ready

# Creating the first account writes to the database; signing in after a
# restart reads it back.
BODY='{"username":"image-check","password":"image-check-password"}'
curl -fsS -o /dev/null -H 'Content-Type: application/json' -d "$BODY" "$URL/api/auth/setup"
curl -fsS -o /dev/null "$URL/login"
docker restart "$NAME" >/dev/null
wait_ready
curl -fsS -o /dev/null -H 'Content-Type: application/json' -d "$BODY" "$URL/api/auth/login"

# What downloads need (yt-dlp itself is fetched at run time).
docker exec "$NAME" sh -c 'ffmpeg -version >/dev/null && python3 --version'
echo "The image starts, keeps its data and lets you sign in."
