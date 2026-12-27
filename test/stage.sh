#!/bin/sh
# A throwaway copy of the whole stack on https://localhost:18444: its own docs folder and its own tmux socket.
# The live Homebot, the live tmuxlab and your tmux sessions are never touched.
#   test/stage.sh up | down | fresh (empty database and state, for the next suite) | agents | agents-stop | engine-stop | engine-start | apps (real app containers: create, update, delete, limits, the fence)
#   | gate (apps at their own addresses, in a browser; needs `up` first) | move (an old app moved over, on a throwaway Prefect)
#   | whole (one app's whole life with real containers, in a browser; needs `up` first)
#   | company (one company from its first account to a removal: real workspaces, a stand-in model; needs `up` first)
#   | upgrade (a one-person Homebot made by old code, upgraded, compared, taken back; needs `up` first)
#   | upgrade-move (`upgrade.js move` for real, as throwaway systemd units: failures, a kill, a move, and back; needs `up` first)
#   | boundaries (every route tried through Caddy signed out, as a viewer and from another site; needs `up` first)
#   | costs: node test/costs-e2e.mjs (the cost screens with known figures; needs `up` first)
#   | workspaces (real workspace containers: the image, the fence, the limits, sleep and wake)
#   | agents-real (Claude, Codex and OpenCode in real workspaces, asked by a stand-in model)
# The benchmark is its own script, with its own names: test/bench.sh
set -eu
cd "$(dirname "$0")/.."
STAGE="${STAGE_DIR:-/tmp/homebot-stage}"
TMUXLAB_DIR="${TMUXLAB_DIR:-$PWD/tmuxlab}" # this branch’s terminal server (npm ci there once)
export READER_NAME=homebot-stage-reader CADDY_NAME=homebot-stage-caddy READER_PORT=13001 \
  HOMEBOT_SITES='https://localhost:18444, https://127.0.0.1:18444' TMUXLAB_UPSTREAM=127.0.0.1:7682 TMUXLAB_KEY=stage-token-1234 \
  DOCS_PASSWORD=stage-passphrase-0123 AUTH_SECRET=stage-secret-0123456789 DOCS_DIR="${STAGE_DOCS:-$STAGE/docs}" \
  HOMEBOT_METRICS_PORT=9465 AGENTS_PORT=7691 AGENTS_KEY=stage-agents-key-0123 \
  DB_NAME=homebot-stage-db DB_PORT=15434 DB_PASSWORD=stage-db-password \
  APK_DIR="${APK_DIR:-$STAGE/apk}" \
  HOMEBOT_WEBAPPS="$STAGE/webapps" HOMEBOT_APP_PREFIX=homebot-stage-app HOMEBOT_APP_NET=10.214 HOMEBOT_APP_IMAGE=homebot-stage-app:latest \
  HOMEBOT_APP_PORTS=18600-18607 \
  HOMEBOT_MANAGER_SOCKET="$STAGE/manager.sock" HOMEBOT_WORKSPACE_PREFIX=homebot-stage-ws HOMEBOT_WORKSPACE_NET=10.216 \
  HOMEBOT_WORKSPACE_IMAGE=homebot-stage-workspace:latest HOMEBOT_WORKSPACE_RUNTIME="${STAGE_WORKSPACE_RUNTIME:-runc}"
HOMEBOT_APP_SITES="$(node scripts/app-sites.mjs | cut -d= -f2-)"; export HOMEBOT_APP_SITES
# a compose project per worktree, so "down" only ever removes what this worktree started
PROJECT="homebot-stage-$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_\n-' -)"
compose() { docker compose -p "$PROJECT" --env-file /dev/null "$@"; }
# the folder, ports and container names are the same for every worktree: one stage at a time.
# It is taken by its containers, by its agent service (stages from before the owner file), or by the owner file that "up"
# writes before it starts anything, so two cannot start at once while images are still building.
not_taken() {
  other=$(docker ps -a --filter "name=^($CADDY_NAME|$READER_NAME|$DB_NAME)\$" --format '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}}' | grep -v "^$PROJECT " | head -n 1)
  other=${other#* }
  pid=$(cat "$STAGE/agents.pid" 2>/dev/null) && dir=$(readlink "/proc/$pid/cwd") && [ "$dir" != "$(pwd -P)" ] && other=$dir
  owner=$(cat "$STAGE/owner" 2>/dev/null) && [ "$owner" != "$PWD" ] && other=$owner
  [ -z "$other" ] || { echo "a stage is already running: $other (stop it there first; if that worktree is gone, remove $STAGE/owner)" >&2; exit 1; }
}
claim() {
  mkdir -p "$STAGE"
  (set -C; echo "$PWD" > "$STAGE/owner") 2>/dev/null || true
  not_taken
}
no_apps() {
  [ -z "$(docker ps -aq --filter "label=homebot.app=$HOMEBOT_APP_PREFIX")" ] ||
    { echo "stage app containers already exist: another run is under way, or one left them (\"$0 down\" in its worktree removes them)" >&2; exit 1; }
}
engine_start() {
  (cd "$TMUXLAB_DIR" && TMUXLAB_SOCKET=tlstage TMUXLAB_HOME="$STAGE/conf" TMUXLAB_TOKEN="${STAGE_ENGINE_TOKEN:-stage-token-1234}" PORT=7682 HOST=127.0.0.1 \
    nohup node server.js > "$STAGE/engine.log" 2>&1 & echo $! > "$STAGE/engine.pid")
}
# the only part of the stage that talks to Docker; app containers are asked for through it
manager_stop() { [ -f "$STAGE/manager.pid" ] && kill "$(cat "$STAGE/manager.pid")" 2>/dev/null || true; rm -f "$STAGE/manager.pid"; }
manager_start() {
  manager_stop
  mkdir -p "$STAGE"
  nohup node agents/workspace-manager.js > "$STAGE/manager.log" 2>&1 &
  echo $! > "$STAGE/manager.pid"
  for _ in $(seq 50); do [ -S "$HOMEBOT_MANAGER_SOCKET" ] && return 0; sleep 0.1; done
  echo "the stage's workspace manager did not start: see $STAGE/manager.log" >&2; return 1
}
# these bring a workspace manager of their own, under the stage's names: the stage's would measure and halt theirs too
alone() {
  had=; [ -f "$STAGE/manager.pid" ] && had=1; manager_stop
  ok=0; node "$1" || ok=1
  [ -z "$had" ] || manager_start
  exit $ok
}
agents_stop() { [ -f "$STAGE/agents.pid" ] && kill "$(cat "$STAGE/agents.pid")" 2>/dev/null || true; rm -f "$STAGE/agents.pid"; }
agents_start() { # stand-in agents: no model, no cost
  agents_stop
  manager_start
  rm -f "$STAGE/workspace.json" "$STAGE/gh.log" "$STAGE/gh-merged" "$STAGE/gh-number" "$STAGE/gh-head" "$STAGE/gh-checks" "$STAGE/gh-review"
  stand_in_gh
  PATH="$STAGE/bin:$PATH" AGENTS_FAKE=1 DATABASE_URL="postgres://homebot:$DB_PASSWORD@127.0.0.1:$DB_PORT/homebot" AGENTS_STATE="$STAGE/workspace.json" AGENTS_SEED=/nonexistent AGENTS_UPLOADS="$STAGE/uploads" TMUXLAB_UPSTREAM=127.0.0.1:7682 nohup node agents/server.js > "$STAGE/agents.log" 2>&1 &
  echo $! > "$STAGE/agents.pid"
  stage_account
}
# the account the browser tests sign in with (stage@example.test, the passphrase again); made once, 409 after that
stage_account() {
  for _ in $(seq 30); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$AGENTS_PORT/api/auth/setup" -H "Authorization: Bearer $AGENTS_KEY" \
      -H 'Origin: https://localhost:18444' -H 'X-Forwarded-Host: localhost:18444' \
      -d "{\"passphrase\":\"$DOCS_PASSWORD\",\"email\":\"stage@example.test\",\"password\":\"$DOCS_PASSWORD\"}") || true
    case "$code" in 200|409) return 0 ;; esac
    sleep 1
  done
  echo "the stage account could not be made (last answer $code): see $STAGE/agents.log" >&2; return 1
}
# a stand-in gh for the stage's agents only: one pull request, #12 (or the number in gh-number), that can be merged once; GitHub is never asked
stand_in_gh() {
  mkdir -p "$STAGE/bin"
  cat > "$STAGE/bin/gh" <<GH
#!/bin/sh
echo "\$*" >> "$STAGE/gh.log"
n=\$(cat "$STAGE/gh-number" 2>/dev/null || echo 12)
state=OPEN; [ -f "$STAGE/gh-merged" ] && state=MERGED
head=\$(cat "$STAGE/gh-head" 2>/dev/null || echo homebot/banner)
checks=\$(cat "$STAGE/gh-checks" 2>/dev/null || echo '[{"conclusion":"SUCCESS"},{"conclusion":"SUCCESS"}]')
case "\$1 \$2" in
  "pr view") printf '{"number":%s,"title":"A coloured banner","url":"https://github.com/example/board-repo/pull/%s","state":"%s","isDraft":false,"baseRefName":"main","headRefName":"%s","headRefOid":"%s","isCrossRepository":false,"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","reviewDecision":"","statusCheckRollup":%s}\n' "\$n" "\$n" "\$state" "\$head" 0123456789abcdef0123456789abcdef01234567 "\$checks" ;;
  "repo view") echo '{"squashMergeAllowed":true,"rebaseMergeAllowed":true,"mergeCommitAllowed":false,"deleteBranchOnMerge":false}' ;;
  "pr list") printf '[{"number":%s,"title":"A coloured banner","url":"https://github.com/example/board-repo/pull/%s","headRefName":"homebot/banner","isDraft":true}]\n' "\$n" "\$n" ;;
  "pr merge") [ "\$state" = OPEN ] || { echo 'Pull request is already merged' >&2; exit 1; }; touch "$STAGE/gh-merged" ;;
  "api -X") ;;
  "api graphql") cat "$STAGE/gh-review" ;;
  *) echo "stand-in gh: \$*" >&2; exit 1 ;;
esac
GH
  chmod +x "$STAGE/bin/gh"
}
apps_down() { # only containers and networks carrying the stage's label
  docker ps -aq --filter "label=homebot.app=$HOMEBOT_APP_PREFIX" | xargs -r docker rm -f
  docker network ls -q --filter "label=homebot.app=$HOMEBOT_APP_PREFIX" | xargs -r docker network rm
}
workspaces_down() { # only what carries the stage's label
  docker ps -aq --filter "label=homebot.workspace=$HOMEBOT_WORKSPACE_PREFIX" | xargs -r docker rm -f
  docker network ls -q --filter "label=homebot.workspace=$HOMEBOT_WORKSPACE_PREFIX" | xargs -r docker network rm
  docker volume ls -q --filter "label=homebot.workspace=$HOMEBOT_WORKSPACE_PREFIX" | xargs -r docker volume rm
}
# an empty database and none of an earlier suite's chats, tickets or sessions
empty() {
  agents_stop
  docker exec "$DB_NAME" psql -q -U homebot -d postgres -c 'drop database homebot with (force)' -c 'create database homebot'
  rm -rf "$STAGE"/workspace.json* "$STAGE"/tasks.json* "$STAGE"/pipelines.json* "$STAGE"/*drafts.json* "$STAGE/alerts.json" "$STAGE/uploads" "$STAGE/home" "$STAGE/opencode-bridge" "$STAGE/webapps" "$STAGE/company"
  tmux -L tlstage kill-server 2>/dev/null || true
}
engine_stop() { [ -f "$STAGE/engine.pid" ] && kill "$(cat "$STAGE/engine.pid")" 2>/dev/null || true; rm -f "$STAGE/engine.pid"; }
case "${1:-}" in up|down|fresh|company|upgrade|upgrade-move|apps|gate|move|whole|boundaries|workspaces|agents-real|engine-stop|engine-start) not_taken ;; esac
case "${1:-}" in apps|move|whole|company|upgrade|upgrade-move) no_apps ;; esac
case "${1:-}" in
  up)
    claim
    mkdir -p "$STAGE/apk" "$STAGE/conf" "$STAGE/docs/a b/it's ü"
    printf '# Staging note\n\nA file to read beside the terminal.\n' > "$STAGE/docs/a b/it's ü/note.md"
    printf '# Welcome\n' > "$STAGE/docs/README.md"
    # a stand-in agent: works, asks, finishes, each time Enter is pressed (the server knows it by its name)
    cat > "$STAGE/docs/claude" <<'AGENT'
#!/bin/bash
clear; echo '● Reading the project'; echo '… (esc to interrupt)'; read -r _
clear; printf 'Bash command\n  rm -rf build\nDo you want to proceed?\n\342\235\257 1. Yes\n  2. No\n'; read -r _
clear; echo '● Building'; echo '… (esc to interrupt)'; read -r _
clear; echo '● All done'; read -r _
AGENT
    chmod a+rx "$STAGE/docs/claude"
    chmod -R a+rX "$STAGE/docs"
    # a stand-in build, unless APK_DIR already holds a real one
    [ -f "$APK_DIR/homebot.apk" ] || { echo stand-in > "$APK_DIR/homebot.apk"; echo 1.0.0 > "$APK_DIR/homebot.version"; }
    chmod -R a+rX "$APK_DIR"
    [ -f "$STAGE/engine.pid" ] || engine_start
    compose up -d --build --wait
    agents_start ;; # after the database, so the first start makes its tables
  down)
    compose down -v
    apps_down
    workspaces_down
    manager_stop
    engine_stop
    agents_stop
    tmux -L tlstage kill-server 2>/dev/null || true
    # the apps' secrets this stage wrote to memory-backed storage (agents/secrets-file.js)
    node -e "import('./agents/secrets-file.js').then((m) => require('node:fs').rmSync(m.memoryDir(process.env.HOMEBOT_WEBAPPS), { recursive: true, force: true }))"
    rm -f "$STAGE/owner" ;;
  fresh) empty; agents_start ;; # as after "up", without the build
  company) # its own agent service, on the stage's port, with real workspaces and apps; leaves a fresh stage
    empty; workspaces_down; apps_down; manager_start
    ok=0; node test/company-e2e.mjs || ok=1
    manager_stop; sleep 1 # nothing may start a container while they are removed
    workspaces_down && apps_down || ok=1
    empty; agents_start; exit $ok ;;
  upgrade) # the code of UPGRADE_FROM (the last one-person version), filled, upgraded to this one and taken back; leaves a fresh stage
    empty; workspaces_down; manager_start
    ok=0; node test/upgrade-e2e.mjs || ok=1
    manager_stop; sleep 1
    workspaces_down && apps_down || ok=1
    empty; agents_start; exit $ok ;;
  upgrade-move) # commit first: it runs a clone of HEAD. Leaves a fresh stage
    empty; workspaces_down; manager_start
    ok=0; node test/move-e2e.mjs || ok=1
    manager_stop; sleep 1
    workspaces_down && apps_down || ok=1
    empty; agents_start; exit $ok ;;
  agents) agents_start ;; # the stand-ins again, after test/opencode-e2e.mjs had the port
  agents-stop) agents_stop ;;
  engine-stop) engine_stop ;;
  engine-start) engine_start ;;
  apps) node test/app-box-real.mjs ;;
  gate) manager_start; node test/gate-e2e.mjs ;;
  boundaries) node test/boundaries-e2e.mjs ;;
  move) node test/move-apps-real.mjs ;;
  workspaces) alone test/workspace-real.mjs ;;
  agents-real) alone test/workspace-agents-real.mjs ;;
  whole) # its own agent service, on the stage's port, with the real app platform
    agents_stop; node test/whole-real.mjs || { agents_start; exit 1; }; agents_start ;;
  *) echo "usage: $0 up|down|agents|agents-stop|engine-stop|engine-start|fresh|company|upgrade|upgrade-move|apps|gate|move|whole|boundaries|workspaces|agents-real" >&2; exit 2 ;;
esac
