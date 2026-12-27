#!/bin/sh
# Every check there is, from a clean stage, then the stage is taken down. Twice by default:
#   CHROME_PATH=… test/all.sh        (once: test/all.sh 1)
# Needs `npm ci` in the root, agents/ and tmuxlab/. OPENCODE_DOWNLOAD=1 or OPENCODE_DIR=… also runs the real-OpenCode suite.
# Logs: /tmp/homebot-all/<round>-<name>.log
set -u
cd "$(dirname "$0")/.."
: "${CHROME_PATH:?set CHROME_PATH to a Chromium}"
LOGS=/tmp/homebot-all
DB=homebot-test-db # the unit tests get a database server of their own: they make roles, which belong to the whole server
rm -rf "$LOGS"; mkdir -p "$LOGS"
failed=''
run() { # name, seconds, command…
  name=$1 seconds=$2; shift 2
  start=$(date +%s)
  if timeout "$seconds" "$@" > "$LOGS/$round-$name.log" 2>&1; then r=ok; else r=FAILED; failed="$failed $round-$name"; fi
  echo "$r  $round-$name  $(($(date +%s) - start))s"
}
unit_db() {
  docker rm -f "$DB" >/dev/null 2>&1
  docker run -d --name "$DB" --label homebot.test=all --tmpfs /var/lib/postgresql/data -p 127.0.0.1:15499:5432 \
    -e POSTGRES_PASSWORD=test postgres:17-alpine -c fsync=off -c max_connections=400 >/dev/null
  for _ in $(seq 60); do docker exec "$DB" pg_isready -q -h 127.0.0.1 -U postgres && return 0; sleep 1; done
  return 1
}
trap 'docker rm -f "$DB" >/dev/null 2>&1' EXIT

for round in $(seq "${1:-2}"); do
  test/stage.sh down > "$LOGS/$round-down.log" 2>&1 || { echo "the stage cannot be taken: see $LOGS/$round-down.log"; exit 1; }
  run unit 600 npm test
  unit_db || { echo 'the test database did not start'; exit 1; }
  run unit-agents 1200 env TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:15499/postgres HOMEBOT_DB_CONTAINER="$DB" \
    sh -c 'cd agents && node --require ../test/tmp-dir.js --test --test-concurrency=4 test/*.test.js'
  docker rm -f "$DB" >/dev/null 2>&1
  run stage-up 1800 test/stage.sh up
  # the browser suites, each on an empty database
  for suite in home nav chat quick workbench panel ui-elements look motion app apps canvas new-app board together admin costs html opencode-screens opencode-editor e2e phone opencode; do
    name=$suite-e2e; [ "$suite" = e2e ] && name=e2e
    test/stage.sh fresh > "$LOGS/$round-fresh.log" 2>&1 || { echo "FAILED  $round-fresh before $name"; failed="$failed $round-fresh"; continue; }
    run "$name" 900 node "test/$name.mjs"
  done
  test/stage.sh fresh > "$LOGS/$round-fresh.log" 2>&1 || failed="$failed $round-fresh"
  for check in boundaries gate company upgrade whole move apps workspaces agents-real; do
    run "$check" 1800 test/stage.sh "$check"
  done
  run stage-down 600 test/stage.sh down
  left=$(docker ps -a --format '{{.Names}}' --filter name=homebot-stage)
  [ -z "$left" ] || { echo "FAILED  $round: the stage left containers behind: $left"; failed="$failed $round-cleanup"; }
done
[ -z "$failed" ] && echo "all passed" || { echo "failed:$failed"; exit 1; }
