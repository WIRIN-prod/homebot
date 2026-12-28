#!/bin/sh
# The entrypoint of every app container. As root, in the container's own network: fences the app off from home, then
# drops to the app's user for good. Any rule that cannot be set ends the start.
#   HOMEBOT_UID, HOMEBOT_GID  the app's user
#   HOMEBOT_OPEN              "address:port address:port": the ask endpoint and the devices the owner allowed
#   HOMEBOT_SHUT              this machine's own addresses, also the public ones
#   HOMEBOT_ONLY              set for a workspace restricted to a list: the only addresses and ranges of the internet left
#   HOMEBOT_LEGACY            set under gVisor, whose network takes the rules of iptables-legacy only
# Workspaces use this fence too (workspaces/Dockerfile).
set -euf
# what runs as root comes from the system's own folders, never from one the fenced user can write to
user_path=$PATH
PATH=/usr/sbin:/usr/bin:/sbin:/bin
[ "${HOMEBOT_UID:-0}" -gt 0 ] && [ "${HOMEBOT_GID:-0}" -gt 0 ] || { echo 'fence: no user for the app' >&2; exit 1; }
ipt="iptables${HOMEBOT_LEGACY:+-legacy}" ip6="ip6tables${HOMEBOT_LEGACY:+-legacy}"
out() { "$ipt" -w -A OUTPUT "$@"; }
# refuses what matches: shut <iptables or ip6tables> <match…>. A plain REJECT locks gVisor's network up for good
shut() {
  by=$1; shift
  [ -n "${HOMEBOT_LEGACY:-}" ] || { "$by" -w -A OUTPUT "$@" -j REJECT; return; }
  "$by" -w -A OUTPUT "$@" -p tcp -j REJECT --reject-with tcp-reset
  "$by" -w -A OUTPUT "$@" -j DROP
}

"$ipt" -w -F OUTPUT
# answers to Caddy and Homebot. gVisor's network tracks no connections, so under it nobody can dial in over TCP
[ -n "${HOMEBOT_LEGACY:-}" ] || out -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
out -o lo -j ACCEPT                                      # itself, and Docker's DNS at 127.0.0.11
for at in ${HOMEBOT_OPEN:-}; do
  for protocol in tcp udp; do out -p "$protocol" -d "${at%:*}" --dport "${at##*:}" -j ACCEPT; done
done
# Docker's DNS asks a "host(…)" server from the host; any other it asks from in here, so port 53 is opened to those
for server in $(sed -n 's/^# ExtServers: \[\(.*\)\]$/\1/p' /etc/resolv.conf); do
  case $server in *[!0-9.]*) ;; *) for protocol in tcp udp; do out -p "$protocol" -d "$server" --dport 53 -j ACCEPT; done ;; esac
done
# private, Tailscale, link-local, multicast, reserved and a cloud's platform address
for to in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/4 240.0.0.0/4 168.63.129.16 ${HOMEBOT_SHUT:-}; do
  shut "$ipt" -d "$to"
done
if [ -n "${HOMEBOT_ONLY+set}" ]; then
  for to in $HOMEBOT_ONLY; do out -d "$to" -j ACCEPT; done
  shut "$ipt"
fi
# apps get no IPv6 at all: a home device may have a public IPv6 address, which no range would catch
"$ip6" -w -F OUTPUT
"$ip6" -w -A OUTPUT -o lo -j ACCEPT
shut "$ip6"

exec setpriv --reuid "$HOMEBOT_UID" --regid "$HOMEBOT_GID" --clear-groups --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs \
  -- /usr/bin/env PATH="$user_path" /usr/bin/tini -g -- "$@"
