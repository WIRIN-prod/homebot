#!/bin/sh
# The agent tests with a throwaway database of their own, never the live one: they make roles, which belong to the whole
# server. Needs `npm ci` in agents/ and in the root, and Docker. Each run has its own container and port, so runs can overlap.
cd "$(dirname "$0")/../agents" || exit 1
db=homebot-test-db-$$ tests=''
trap '[ -z "$tests" ] || kill $tests 2>/dev/null; docker rm -f "$db" >/dev/null 2>&1' EXIT
trap 'exit 130' INT TERM HUP
# The database lives as long as its stdin, which closes when this script is gone. A stopped pipeline step is killed
# with SIGKILL, which no trap sees.
tail --pid=$$ -f /dev/null | docker run -i --rm --name "$db" --label homebot.test=agents --tmpfs /var/lib/postgresql/data \
  -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=test --entrypoint sh postgres:17-alpine \
  -c 'docker-entrypoint.sh postgres -c fsync=off -c max_connections=400 & cat >/dev/null' >/dev/null 2>&1 &
client=$!
n=0
until docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres 2>/dev/null; do
  n=$((n + 1))
  if [ "$n" -gt 120 ] || ! kill -0 "$client" 2>/dev/null; then echo 'the test database did not start' >&2; exit 1; fi
  sleep 1
done
port=$(docker port "$db" 5432/tcp | sed 's/.*://;q')
# a dead Prefect, never the live one or the shell's: the stand-ins only answer under /prefect/api
PREFECT_API=http://127.0.0.1:9/prefect/api TEST_DATABASE_URL="postgres://postgres:test@127.0.0.1:$port/postgres" HOMEBOT_DB_CONTAINER="$db" \
  node --require ../test/tmp-dir.js --test --test-concurrency=4 test/*.test.js &
tests=$!
wait "$tests"
code=$?
tests=''
exit "$code"
