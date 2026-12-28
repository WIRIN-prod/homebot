#!/bin/bash
# What a runtime does under Docker, in figures: trials/probe.sh <runtime>. Never ends early: each line says ok or FAIL.
R=$1 I=${2:-debian:trixie-slim} H="docker run --rm --runtime $1 --cap-drop ALL --security-opt no-new-privileges"
say() { printf '%-5s %-46s %s\n' "$1" "$2" "$(tr '\n' ' ' <<<"$3" | cut -c1-260)"; }
yes() { local what=$1; shift; local o; if o=$(timeout 90 "$@" 2>&1); then say ok "$what" "$o"; else say FAIL "$what" "$o"; fi; }
no() { local what=$1; shift; local o; if o=$(timeout 90 "$@" 2>&1); then say FAIL "$what" "$o"; else say ok "$what" "refused: $o"; fi; }
now() { date +%s%3N; }
docker pull -q "$I" >/dev/null; docker pull -q alpine >/dev/null
say info "server's kernel" "$(uname -r)"
yes "kernel inside" $H $I uname -r
yes "no root, read-only system, 512 MB" $H --user 1000:1000 --read-only --tmpfs /tmp --memory 512m --cpus 1 $I sh -c 'id -u; grep MemTotal /proc/meminfo; ! touch /x 2>/dev/null'
yes "DNS and internet" $H alpine wget -q -T 10 -O /dev/null https://example.com
docker network create p-net >/dev/null; docker network create --internal p-shut >/dev/null
docker run -d --name p-gw --network p-shut --runtime runc busybox sh -c 'mkdir /w; echo gateway-ok > /w/index.html; httpd -f -h /w' >/dev/null; sleep 1
ip=$(docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}" p-gw)
yes "closed network: the gateway answers, by address" $H --network p-shut alpine wget -q -T 10 -O - http://$ip
yes "closed network: the gateway answers, by name" $H --network p-shut alpine wget -q -T 10 -O - http://p-gw
no "closed network: the internet does not" $H --network p-shut alpine wget -q -T 6 -O /dev/null http://1.1.1.1
# is the network there from a container's first moment? 20 starts on each kind of network, four at a time
first() { # network, address, port → ms until the first connection, or never
  docker run --rm --runtime $R --network $1 alpine sh -c "for i in \$(seq 100); do nc -z -w 1 $2 $3 2>/dev/null && { echo \$i; exit; }; sleep 0.05; done; echo never"
}
export -f first; export R
for n in "p-shut $ip 80" "p-net 1.1.1.1 443"; do
  o=$(seq 20 | xargs -P 4 -I{} bash -c "first $n" 2>&1 | sort | uniq -c | awk '{printf "%s× at try %s; ", $1, $2}')
  say info "first connection, ${n%% *}, 20 starts" "$o"
done
docker volume create p-vol >/dev/null; $H -v p-vol:/v alpine sh -c 'echo kept > /v/f' >/dev/null 2>&1
yes "a volume outlives its container" $H -v p-vol:/v alpine grep kept /v/f
docker run -d --name p-long --runtime $R --memory 512m --pids-limit 200 -v p-vol:/v alpine sleep infinity >/dev/null 2>&1
yes "docker exec" docker exec p-long echo in
yes "exec: input, output and exit code" bash -c 'o=$(echo hello | docker exec -i p-long sh -c "cat; exit 7"); s=$?; echo "$o $s"; [ "$o $s" = "hello 7" ]'
yes "stop, start, files still there" bash -c 'docker exec p-long sh -c "echo a > /root/a"; docker stop -t 2 p-long >/dev/null && docker start p-long >/dev/null && docker exec p-long cat /root/a'
yes "docker cp in and out" bash -c 'echo x > /tmp/x; docker cp -q /tmp/x p-long:/root/x && docker cp -q p-long:/root/x /tmp/y && docker exec p-long cat /root/x'
s=$(now); timeout 60 docker exec p-long sh -c 'tail /dev/zero' >/dev/null 2>&1; c=$?
say info "a program that eats all memory" "exit $c after $(( $(now) - s )) ms; container then: $(docker inspect -f '{{.State.Running}}, OOMKilled {{.State.OOMKilled}}' p-long)"
yes "the container still answers" docker exec p-long echo alive
docker rm -f p-long >/dev/null; docker run -d --name p-long --runtime $R --memory 512m --pids-limit 200 --user 1000 alpine sleep infinity >/dev/null 2>&1
timeout 25 docker exec p-long sh -c 'f() { f | f & }; f; sleep 15' >/dev/null 2>&1; say info "fork bomb, 200 processes at most" "server's load $(cut -d' ' -f1 /proc/loadavg)"
yes "docker still answers, and it can be removed" bash -c 'time docker rm -f p-long' 
t=(); for i in 1 2 3 4 5 6 7; do s=$(now); docker run --rm --runtime $R alpine true >/dev/null 2>&1; t+=($(( $(now) - s ))); done
say info "start and end, ms, 7 times" "${t[*]}"
avail() { sync; sleep 3; awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo; }
for i in 1 2 3; do s=$(now); docker run -d --name p-s --runtime $R alpine sleep 99 >/dev/null 2>&1; docker exec p-s true; m=$(now); docker rm -f p-s >/dev/null; say info "ready after / removed after, ms" "$((m - s)) / $(( $(now) - m ))"; done
a=$(avail); for i in 1 2 3 4 5; do docker run -d --name p-m$i --runtime $R --memory 1g alpine sleep infinity >/dev/null 2>&1; done; b=$(avail)
say info "memory of an idle container, MB (mean of 5)" "$(( (a - b) / 5 )); running: $(docker ps -q --filter name=p-m | wc -l)"
docker rm -f p-m1 p-m2 p-m3 p-m4 p-m5 >/dev/null
W='i=0; while [ $i -lt 3000 ]; do echo $i > /d/$i; i=$((i+1)); done; cat /d/* | wc -c; rm -r /d/*'
s=$(now); docker run --rm --runtime $R -v p-vol:/d alpine sh -c "$W" >/dev/null 2>&1; say info "3000 small files on a volume" "$(( $(now) - s )) ms"
docker rm -f p-gw >/dev/null; docker volume rm p-vol >/dev/null; docker network rm p-net p-shut >/dev/null
