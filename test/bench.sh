#!/bin/sh
# The benchmark: a second Homebot in Docker with made-up data and stand-in agents, loaded through its own Caddy, then
# removed. The live Homebot is never touched. Results go to $OUT (default /tmp/homebot-bench/<time>).
#   test/bench.sh           the full run: the design note's targets, 30 minutes of load
#   test/bench.sh quick     before each release: less data, 2 minutes of load; fails when a target is missed
#   test/bench.sh down      remove what a stopped run left
#   node test/bench/memory.mjs   what a real idle agent and a workspace take (no model is asked)
set -eu
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=homebot-bench
compose() { docker compose --env-file /dev/null -f test/bench/compose.yml --profile load "$@"; }
MIN_FREE_MB="${MIN_FREE_MB:-3072}"
free_mb() { awk '/MemAvailable/ { print int($2 / 1024) }' /proc/meminfo; }
case "${1:-full}" in
  down) compose down -v --remove-orphans; exit ;;
  quick) export SCALE_CHATS="${SCALE_CHATS:-10}" SCALE_ITEMS="${SCALE_ITEMS:-50}" DURATION="${DURATION:-120}" TURN="${TURN:-15}" ;;
  full) ;;
  *) echo "usage: $0 [full|quick|down]" >&2; exit 2 ;;
esac
[ -z "$(docker ps -aq --filter label=com.docker.compose.project=$COMPOSE_PROJECT_NAME)" ] || { echo "a benchmark is already there: wait for it, or $0 down" >&2; exit 1; }
# the containers' limits add up to 7 GB
[ "$(free_mb)" -ge $((MIN_FREE_MB + 7168)) ] || { echo "only $(free_mb) MB of memory is free; $((MIN_FREE_MB + 7168)) is needed" >&2; exit 1; }
OUT="${OUT:-/tmp/homebot-bench/$(date +%Y%m%d-%H%M%S)}"; mkdir -p "$OUT"; echo "results: $OUT"
watch_pid=
cleanup() { [ -z "$watch_pid" ] || kill "$watch_pid" 2>/dev/null || true; compose logs --no-color app > "$OUT/app.log" 2>&1 || true; compose down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT TERM
mkdir -p agents/node_modules tmuxlab/node_modules # what compose.yml covers must be there
compose build -q net reader
compose up -d net db app terminals reader caddy
# every few seconds: what each container takes, and stop everything if this machine runs short
(
  while sleep 5; do
    if [ "$(free_mb)" -lt "$MIN_FREE_MB" ]; then echo "free memory is low: stopping the benchmark" | tee "$OUT/stopped" >&2; compose kill >/dev/null 2>&1; exit; fi
    ids=$(compose ps -q)
    [ -z "$ids" ] || docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' $ids >> "$OUT/stats.txt" 2>/dev/null || true
  done
) &
watch_pid=$!
echo "seeding"
i=0
until compose exec -T app node -e "fetch('http://127.0.0.1:7690/healthz',{headers:{authorization:'Bearer bench-agents-key-0123'}}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; do
  i=$((i + 1)); [ "$i" -lt 180 ] && [ -n "$(compose ps -q --status running app)" ] || { compose logs --tail 40 app >&2; exit 1; }
  sleep 5
done
compose run --rm -T load | tee "$OUT/load.log" | grep --line-buffered -v '^RESULTS '
[ ! -e "$OUT/stopped" ] || exit 1
grep -q '^RESULTS ' "$OUT/load.log" || { echo "the load did not finish: see $OUT/load.log and $OUT/app.log" >&2; exit 1; }
compose exec -T app node /src/test/bench/probe.mjs > "$OUT/probe.json"
node test/bench/report.mjs "$OUT"
