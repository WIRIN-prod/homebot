#!/usr/bin/env bash
# Builds the app image, runs the runners' tests in it, then both sample apps the way Homebot will run one.
# Needs Docker. Touches only containers it starts itself and a folder under /tmp.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
image=homebot-app:test
name=homebot-app-test-$$
data=$(mktemp -d /tmp/homebot-app-test.XXXXXX)
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$data"' EXIT

docker build -q -t "$image" "$here" >/dev/null
docker run --rm --read-only --tmpfs /tmp --user "$(id -u):$(id -g)" -v "$here/python:/opt/homebot:ro" -w /opt/homebot --entrypoint python "$image" -m unittest test_homebot
# schedules, webhooks and flows against a real Prefect; a few minutes
docker run --rm --read-only --tmpfs /tmp --user "$(id -u):$(id -g)" -v "$here/python:/opt/homebot:ro" -w /opt/homebot --entrypoint python "$image" -m unittest test_flows 2>&1 |
  grep -E -A30 '^(Ran|OK|FAIL|ERROR|Traceback)'

docker run --rm --read-only --tmpfs /tmp --user "$(id -u):$(id -g)" -v "$here:/src:ro" \
  --entrypoint node "$image" --test /src/test/shared.test.mjs /src/test/graph.test.mjs

start() {
  docker run -d --name "$name" --user 0:0 --read-only --tmpfs /tmp --cap-drop ALL --cap-add NET_ADMIN --cap-add SETUID --cap-add SETGID --cap-add SETPCAP \
    --security-opt no-new-privileges -e "HOMEBOT_UID=$(id -u)" -e "HOMEBOT_GID=$(id -g)" \
    --memory 256m --pids-limit 128 -p 127.0.0.1::8000 -v "$here/examples/$sample:/app:ro" -v "$here/examples/$sample/app.json:/homebot/app.json:ro" \
    -v "$data:/data" "$image" >/dev/null
  url=http://$(docker port "$name" 8000/tcp)
  curl -sf --retry 30 --retry-delay 1 --retry-all-errors "$url/_homebot/health" >/dev/null || { docker logs "$name"; exit 1; }
}

for sample in todo todo-node; do
  start
  curl -sf "$url/" | grep -q '<title>To-do</title>'
  curl -sf -H 'content-type: application/json' -d '{"text":"water the plants"}' "$url/api/items" | grep -q 'water the plants'
  curl -s -H 'content-type: application/json' -d '{"text":" "}' "$url/api/items" | grep -q '"error":"[A-Za-z]*Error: Write what needs doing."'
  docker rm -f "$name" >/dev/null

  start # a new container, the same data folder
  curl -sf "$url/api/items" | grep -q 'water the plants'
  [ "$(docker exec "$name" awk '/^Uid/ {print $2}' /proc/1/status)" = "$(id -u)" ] && [ "$(id -u)" != 0 ]
  ! docker exec --user "$(id -u):$(id -g)" "$name" touch /app/x /opt/x 2>/dev/null
  if docker top "$name" | grep -i prefect; then echo 'a Prefect process is running'; exit 1; fi
  echo "memory: $(docker stats --no-stream --format '{{.MemUsage}}' "$name")"
  echo "sample app $sample: OK"
  docker rm -f "$name" >/dev/null
  rm -rf "${data:?}"/*
done
