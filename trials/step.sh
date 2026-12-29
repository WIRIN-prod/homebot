#!/bin/bash
# One Forge step in one sandbox that then goes away: trials/step.sh <runtime> <build|many|docker>. Prints figures; a failure is a line, not an end.
R=$1 I=node:24-bookworm REPO=https://github.com/WIRIN-prod/homebot
now() { date +%s%3N; }
free() { sync; sleep 3; awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo; }
box() { docker run --runtime $R --cpus 4 --memory 4g --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 -e HOME=/tmp -e CI=1 -e NEXT_TELEMETRY_DISABLED=1 "$@"; }
timed() { # what, name, docker arguments…
  local what=$1 name=$2; shift 2; local s=$(now); box --name $name "$@" >/tmp/$name.log 2>&1; local c=$?
  echo "RESULT $what: exit $c after $(( ($(now) - s) / 1000 )) s, OOMKilled $(docker inspect -f '{{.State.OOMKilled}}' $name)"; [ $c = 0 ] || tail -15 /tmp/$name.log; docker rm -f $name >/dev/null
}
docker pull -q $I >/dev/null
if [ $2 = build ]; then
  sudo mkdir -p /p/base /p/a /p/aw /p/b /p/bw; sudo chown -R 1000:1000 /p
  timed "1. from nothing: clone, npm ci, build" cold -v /p/base:/w -w /w $I sh -ec "git clone -q --depth 1 $REPO . ; npm ci --no-audit --no-fund --ignore-scripts; npx next build"
  sudo du -sm /p/base | awk '{print "RESULT prepared project, MB: " $1}'
  s=$(now); for n in a b; do docker volume create -d local -o type=overlay -o device=overlay -o o=lowerdir=/p/base,upperdir=/p/$n,workdir=/p/${n}w vol-$n >/dev/null; done; echo "RESULT two copies of the prepared project made in $(( $(now) - s )) ms"
  timed "2. from a copy: git status, change, build" warm -v vol-a:/w -w /w $I sh -ec 'git status --short | head -3; echo "// x" >> next.config.mjs 2>/dev/null || echo x > x.txt; git add -A; npx next build'
  echo "RESULT the original is unchanged: $(git -c safe.directory='*' -C /p/base status --short | wc -l) changed files; written by the step, MB: $(sudo du -sm /p/a | cut -f1)"
  timed "3. a second copy sees nothing of the first" other -v vol-b:/w -w /w $I sh -ec '[ ! -e x.txt ] && ! git diff HEAD --quiet && exit 1; git diff HEAD --quiet'
fi
if [ $2 = many ]; then
  for n in 1 4 8; do
    s=$(now); seq $n | xargs -P $n -I{} docker run -d --name m{} --runtime $R --cpus 1 --memory 1g $I sleep 300 >/dev/null 2>/tmp/e
    seq $n | xargs -P $n -I{} docker exec m{} node -e 0 2>>/tmp/e; e=$(( $(now) - s )); k=$(docker ps -q --filter name=^m | wc -l)
    s=$(now); docker rm -f $(docker ps -aq --filter name=^m) >/dev/null; echo "RESULT $n at once: all answer after $e ms, $k running, removed in $(( $(now) - s )) ms $(head -c 200 /tmp/e)"
  done
  # 40 short steps, four at a time: is anything left behind?
  a=$(free); s=$(now); seq 40 | xargs -P 4 -I{} docker run --rm --runtime $R --memory 1g $I node -e 'console.log("ok")' 2>&1 | sort | uniq -c; echo "RESULT 40 steps, four at a time: $(( ($(now) - s) / 1000 )) s; memory gone since, MB: $(( a - $(free) )); processes left: $(pgrep -fc 'qemu-system|runsc|containerd-shim-kata')"
fi
if [ $2 = docker ]; then
  # a project whose tests need a database: Docker inside the sandbox, without --privileged
  docker volume create inner >/dev/null
  docker run -d --name dind --runtime $R --cpus 2 --memory 3g --cap-add ALL --security-opt seccomp=unconfined --security-opt apparmor=unconfined -e DOCKER_TLS_CERTDIR= -v inner:/var/lib/docker docker:29-dind >/dev/null
  for i in $(seq 40); do docker exec dind docker info >/dev/null 2>&1 && break; sleep 1; done; echo "RESULT Docker inside: answers after $i s: $(docker exec dind docker info --format '{{.ServerVersion}} {{.Driver}}' 2>&1 | tail -1)"
  docker exec dind docker run --rm alpine echo RESULT a container inside the sandbox works 2>&1 | tail -3
  docker exec dind docker run -d --name pg -e POSTGRES_PASSWORD=x postgres:17-alpine 2>&1 | tail -1; for i in $(seq 30); do docker exec dind docker exec pg pg_isready -q 2>/dev/null && break; sleep 1; done
  echo "RESULT Postgres inside: $(docker exec dind docker exec pg pg_isready 2>&1 | tail -1)"; docker logs dind 2>&1 | grep -iE 'fail|error' | tail -5
  # and a database in the same sandbox without Docker
  s=$(now); docker run --rm --runtime $R --memory 1g --cap-drop ALL --user 70 --tmpfs /var/run/postgresql:uid=70 --tmpfs /d:uid=70 -e PGDATA=/d/x postgres:17-alpine sh -c 'initdb >/dev/null && pg_ctl -w -l /d/l start >/dev/null && psql -d postgres -tc "select 1"' 2>&1 | tail -2; echo "RESULT Postgres as a plain program: $(( $(now) - s )) ms"
fi
exit 0
