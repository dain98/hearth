#!/bin/sh
# Checks a built image the way people run it: test/container.sh <image>
set -eu
image=$1
trap 'docker rm -f hearth-test >/dev/null 2>&1; docker volume rm hearth-test >/dev/null 2>&1' EXIT
fail() { echo "FAILED: $1"; docker logs hearth-test 2>&1 | tail -20; exit 1; }
start() { docker rm -f hearth-test >/dev/null 2>&1 || true; docker run -d --name hearth-test -v hearth-test:/data "$@" "$image" >/dev/null; }
# Runs inside the container, so it doesn't matter which ports are free here.
api() { docker exec hearth-test wget -qO- "$@" 2>/dev/null; }
wait_up() { for _ in $(seq 60); do api http://127.0.0.1:4870/api/session && return; sleep 0.5; done; fail "it never answered"; }
setup='{"houseName":"Test","currency":"USD","timezone":"UTC","name":"Dain","color":"#edbd45","password":"password1"}'

docker volume create hearth-test >/dev/null
docker run --rm --entrypoint chown -v hearth-test:/data "$image" root:root /data

start
wait_up | grep -q '"needsSetup":true' || fail "a new house should need setting up"
api --header 'content-type: application/json' --post-data "$setup" http://127.0.0.1:4870/api/setup >/dev/null || fail "couldn't save to a volume owned by root"
docker exec hearth-test sh -c 'test "$(stat -c %U /proc/1)" = node' || fail "it should run as an ordinary user"
api http://127.0.0.1:4870/ | grep -q '<div id="root">' || fail "the page is missing"

start
wait_up | grep -q '"needsSetup":false' || fail "the house was lost with its container"

if docker run --rm -e RAILWAY_ENVIRONMENT_ID=x "$image" >/dev/null 2>&1; then fail "it should refuse to run on Railway without a volume"; fi
docker volume rm -f hearth-test >/dev/null 2>&1 || true
start -e RAILWAY_ENVIRONMENT_ID=x -e RAILWAY_VOLUME_MOUNT_PATH=/data/other
docker exec hearth-test true && wait_up >/dev/null
docker logs hearth-test 2>&1 | grep -q 'Setup code: ' || fail "a Railway house should ask for a setup code"
echo "The image works."
