#!/bin/bash
# The same trial on a real server beside a live Homebot: trials/here.sh <runtime> <ready|many|build|docker|limits>. Touches only hbtrial-* and $P.
R=$1 I=node:24-bookworm P=${TRIAL_DIR:-/home/wirin/hbtrial-files} T=hbtrial-${1##*.}
now() { date +%s%3N; }
clean() { local c=$(docker ps -aq --filter name=^hbtrial-); [ -z "$c" ] || timeout 60 docker rm -f $c >/dev/null; }
box() { timeout 400 docker run --runtime $R --cpus 4 --memory 4g --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 -e HOME=/tmp -e CI=1 -e NEXT_TELEMETRY_DISABLED=1 "$@"; }
timed() { local what=$1; shift; local s=$(now); box --name $T "$@" >/tmp/$T.log 2>&1; local c=$?; echo "RESULT $R $what: exit $c after $(( ($(now) - s) / 100 ))/10 s"; [ $c = 0 ] || tail -12 /tmp/$T.log; timeout 60 docker rm -f $T >/dev/null; }
clean
case $2 in
ready)
  echo "RESULT $R kernel inside: $(timeout 60 docker run --rm --name $T --runtime $R alpine uname -r 2>&1 | tail -1); here: $(uname -r)"
  echo "RESULT $R internet: $(timeout 60 docker run --rm --name $T --runtime $R alpine sh -c 'wget -q -T 10 -O /dev/null https://example.com && echo yes' 2>&1 | tail -1)"
  t=(); for i in 1 2 3 4 5; do s=$(now); timeout 60 docker run -d --name $T --runtime $R --memory 1g alpine sleep 99 >/dev/null 2>&1; timeout 60 docker exec $T true; t+=($(( $(now) - s ))); timeout 60 docker rm -f $T >/dev/null; done; echo "RESULT $R ready after, ms: ${t[*]}"
  echo "RESULT $R network at the first moment, 10 starts: $(seq 10 | xargs -P 2 -I{} timeout 60 docker run --rm --name $T-n{} --runtime $R alpine sh -c 'nc -z -w 1 1.1.1.1 443 && echo there || echo late' 2>&1 | sort | uniq -c | tr '\n' ' ')" ;;
many)
  for n in 4 8; do a=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo); s=$(now); seq $n | xargs -P $n -I{} timeout 100 docker run -d --name $T-{} --runtime $R --cpus 1 --memory 1g alpine sleep 200 >/dev/null; seq $n | xargs -P $n -I{} timeout 60 docker exec $T-{} true; e=$(( $(now) - s )); sleep 3
  b=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo); echo "RESULT $R $n at once: all answer after $e ms; idle memory each about $(( (a - b) / n )) MB"; clean; done ;;
build)
  sudo rm -rf "$P"; mkdir -p $P/base $P/up $P/work; docker volume rm $T-vol >/dev/null 2>&1
  timed "from nothing: clone, npm ci, build" -v $P/base:/w -w /w $I sh -ec 'git clone -q --depth 1 https://github.com/WIRIN-prod/homebot .; npm ci --no-audit --no-fund --ignore-scripts; npx next build'
  docker volume create -d local -o type=overlay -o device=overlay -o o=lowerdir=$P/base,upperdir=$P/up,workdir=$P/work $T-vol >/dev/null
  for i in 1 2 3; do timed "build from the prepared copy, time $i" -v $T-vol:/w -w /w $I sh -ec 'rm -rf .next; npx next build'; done; docker volume rm $T-vol >/dev/null; sudo rm -rf "$P" ;;
limits)
  timeout 60 docker run -d --name $T --runtime $R --memory 512m --user 1000 alpine sleep 200 >/dev/null
  s=$(now); timeout 60 docker exec $T sh -c 'tail /dev/zero' >/dev/null 2>&1; echo "RESULT $R program eats all memory: exit $? after $(( $(now) - s )) ms; sandbox running: $(docker inspect -f '{{.State.Running}}' $T)"
  docker start $T >/dev/null 2>&1; echo "RESULT $R writes to the server's files: $(timeout 60 docker exec $T sh -c 'ls /dev/kvm /dev/sda /home/w1 2>&1 | tr "\n" ";"')" ;;
docker)
  docker volume create $T-inner >/dev/null; s=$(now)
  timeout 90 docker run -d --name $T --runtime $R --cpus 2 --memory 3g --cap-add ALL --security-opt seccomp=unconfined --security-opt apparmor=unconfined -e DOCKER_TLS_CERTDIR= -v $T-inner:/var/lib/docker --entrypoint sh docker:29-dind -c 'mount -o remount,rw /sys/fs/cgroup; mount -o remount,rw /proc/sys; exec dockerd-entrypoint.sh' 2>&1 | tail -1 | cut -c1-200; echo "RESULT $R docker run: $(( $(now) - s )) ms"
  for i in $(seq 25); do timeout 8 docker exec $T docker info >/dev/null 2>&1 && break; sleep 1; done; echo "RESULT $R Docker inside after $i tries: $(timeout 10 docker exec $T docker info --format '{{.ServerVersion}} {{.Driver}}' 2>&1 | tail -1 | cut -c1-200)"
  timeout 60 docker exec $T docker run --rm alpine echo "RESULT a container inside works" 2>&1 | tail -1 | cut -c1-250
  timeout 10 docker logs $T 2>&1 | tail -12 | cut -c1-260; docker inspect -f '{{.State.Status}} exit {{.State.ExitCode}} {{.State.Error}}' $T; timeout 60 docker rm -f $T >/dev/null; docker volume rm $T-inner >/dev/null ;;
esac
clean; exit 0
