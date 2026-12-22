#!/bin/sh
# The entrypoint of every app container. As root, in the container's own network: fences the app off from home, then
# drops to the app's user for good. Any rule that cannot be set ends the start.
#   HOMEBOT_UID, HOMEBOT_GID  the app's user
#   HOMEBOT_OPEN              "address:port address:port": the ask endpoint and the devices the owner allowed
#   HOMEBOT_SHUT              this machine's own addresses, also the public ones
set -euf
[ "${HOMEBOT_UID:-0}" -gt 0 ] && [ "${HOMEBOT_GID:-0}" -gt 0 ] || { echo 'fence: no user for the app' >&2; exit 1; }
out() { iptables -w -A OUTPUT "$@"; }

iptables -w -F OUTPUT
out -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT # answers to Caddy and Homebot
out -o lo -j ACCEPT                                      # itself, and Docker's DNS at 127.0.0.11
for at in ${HOMEBOT_OPEN:-}; do
  for protocol in tcp udp; do out -p "$protocol" -d "${at%:*}" --dport "${at##*:}" -j ACCEPT; done
done
# Docker's DNS asks a "host(…)" server from the host; any other it asks from in here, so port 53 is opened to those
for server in $(sed -n 's/^# ExtServers: \[\(.*\)\]$/\1/p' /etc/resolv.conf); do
  case $server in *[!0-9.]*) ;; *) for protocol in tcp udp; do out -p "$protocol" -d "$server" --dport 53 -j ACCEPT; done ;; esac
done
# private, Tailscale, link-local, multicast and reserved
for to in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/4 240.0.0.0/4 ${HOMEBOT_SHUT:-}; do
  out -d "$to" -j REJECT
done
# apps get no IPv6 at all: a home device may have a public IPv6 address, which no range would catch
ip6tables -w -F OUTPUT
ip6tables -w -A OUTPUT -o lo -j ACCEPT
ip6tables -w -A OUTPUT -j REJECT

exec setpriv --reuid "$HOMEBOT_UID" --regid "$HOMEBOT_GID" --clear-groups --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs \
  -- /usr/bin/tini -g -- "$@"
