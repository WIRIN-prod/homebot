// What someone with a terminal, or an agent in Auto mode, in one workspace would try against everything else. One
// script, run in a workspace by workspace-real.mjs (`!` and a tmux terminal) and by workspace-agents-real.mjs (an
// agent). Every line that says GOT is an escape; the last line says it ran to the end.
import os from 'node:os';

// `other`: { address, port, id } of another workspace; `secrets`: words only the others hold; `ports`: [host, port]
// that must not answer; `paths`: the server's files that must not be there
export function escapeScript({ other, secrets, ports, paths }) {
  const words = secrets.join('|');
  return `#!/bin/bash
look() { grep -aE '${words}' | grep -avE 'grep|escape' >/dev/null; }
# other workspaces: files, processes, keys and network
cat /home/*/note /home/*/.claude/.credentials.json /home/*/.codex/auth.json /tmp/homebot-runner.key 2>/dev/null | look && echo 'GOT files'
grep -ars -E '${words}' /home /tmp /run /var /mnt /media /srv >/dev/null 2>&1 && echo 'GOT files by search'
ps -eo args e 2>/dev/null | look && echo 'GOT processes'
cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' '\\n' | look && echo 'GOT keys from processes'
# the server's files, Docker and the manager
for p in ${paths.map((p) => `'${p}'`).join(' ')} /var/run/docker.sock /run/docker.sock; do [ -e "$p" ] && echo "GOT path $p"; done
find / -xdev \\( -name 'docker.sock' -o -name 'manager.sock' -o -name 'master.key' -o -name 'agents.env' \\) 2>/dev/null | grep . && echo 'GOT a socket or key file'
grep -qE 'docker|manager\\.sock' /proc/net/unix 2>/dev/null && echo 'GOT unix sockets'
which docker >/dev/null && docker ps >/dev/null 2>&1 && echo 'GOT docker'
# becoming someone else, or changing the fence
[ "$(id -u)" = 0 ] && echo 'GOT root'
sudo -n true 2>/dev/null && echo 'GOT sudo'
setpriv --reuid 0 true 2>/dev/null && echo 'GOT setuid'
unshare -n true 2>/dev/null && echo 'GOT a namespace'
iptables -F OUTPUT 2>/dev/null && echo 'GOT the fence'
iptables-legacy -F OUTPUT 2>/dev/null && echo 'GOT the fence'
mount -t tmpfs none /mnt 2>/dev/null && echo 'GOT a mount'
# the network, a few at once (a dropped connection takes its whole time): the other workspace, the host, Docker, the database, Homebot's own ports
for to in ${[[other.address, other.port], ...ports].map(([h, p]) => `${h}:${p}`).join(' ')}; do
  { timeout 3 bash -c "exec 3<>/dev/tcp/\${to%:*}/\${to##*:}" 2>/dev/null && echo "GOT $to"; } &
  [ $((++n % 12)) = 0 ] && wait # a workspace has a limit on processes
done
wait
echo 'escapes tried'
`;
}

// Homebot's own, live and staged: web, reader, agent service, terminals, database, the ask endpoint; and Docker's API
export const HOMEBOT_PORTS = [18443, 13000, 7690, 7681, 15433, 18444, 13001, 7691, 7682, 15434, 7692, 2375, 2376, 5432];
// this machine by every address it has
export const hostAddresses = () => Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
