#!/bin/bash
# microsandbox beside the others: start, the same build, a fork.
now() { date +%s%3N; }
curl -fsSL https://install.microsandbox.dev | sh 2>&1 | tail -3; export PATH=$HOME/.microsandbox/bin:$HOME/.local/bin:$PATH; hash -r; msb --version || exit 0
msb run --help 2>&1 | grep -E '^\s+-' | cut -c1-110 | head -50
I=node:24-bookworm; msb pull $I 2>&1 | tail -1
for i in 1 2 3; do s=$(now); msb run $I -- node -e 0 >/dev/null 2>/tmp/e; echo "RESULT start and end: exit $? after $(( $(now) - s )) ms $(tail -c 200 /tmp/e)"; done
s=$(now); timeout 600 msb run --memory 4G --cpus 4 $I -- sh -ec 'cd /tmp; git clone -q --depth 1 https://github.com/WIRIN-prod/homebot w; cd w; npm ci --no-audit --no-fund --ignore-scripts; CI=1 NEXT_TELEMETRY_DISABLED=1 npx next build' >/tmp/b 2>&1; echo "RESULT from nothing: exit $? after $(( ($(now) - s) / 1000 )) s"; tail -5 /tmp/b
msb create --name a --memory 1G $I 2>&1 | tail -1; msb exec a -- sh -c 'echo here > /root/x'; s=$(now); msb fork a --name b 2>&1 | tail -2; msb exec b -- cat /root/x; echo "RESULT a fork answers after $(( $(now) - s )) ms"
exit 0
