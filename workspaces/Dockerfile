# The image every workspace runs: a shell, git, gh, tmux, Node, Python and the three agents at the versions Homebot
# pins. Built by the workspace manager, with the apps' fence from the build context "apps" (../apps-runtime).
FROM node:24.21.0-trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
  build-essential ca-certificates curl git iptables jq less openssh-client procps python3 python3-pip python3-venv ripgrep tini tmux unzip util-linux \
  && rm -rf /var/lib/apt/lists/*

ARG TARGETARCH=amd64
ARG GH=2.102.0
RUN set -eu; case "$TARGETARCH" in \
    amd64) sum=bb766f710eef8ede859c18578c72c327597cd4c8a85b06001b1f3843c6019386 ;; \
    arm64) sum=7862c86c72f43df3a2d93ddde6f473285b4e2af61b494849846827e513ef6484 ;; \
    *) echo "no gh for $TARGETARCH" >&2; exit 1 ;; esac; \
  curl -fsSL -o /tmp/gh.tar.gz "https://github.com/cli/cli/releases/download/v$GH/gh_${GH}_linux_$TARGETARCH.tar.gz"; \
  echo "$sum  /tmp/gh.tar.gz" | sha256sum -c -; \
  tar -xzf /tmp/gh.tar.gz -C /usr/local --strip-components=1 "gh_${GH}_linux_$TARGETARCH/bin/gh"; rm /tmp/gh.tar.gz

# OpenCode's version is the one agents/opencode-server.js pins (a test holds the two together)
ARG CLAUDE_CODE=2.1.347
ARG CODEX=0.180.0
ARG OPENCODE=2.6.6
RUN npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@$CLAUDE_CODE" "@openai/codex@$CODEX" "@opencode/cli@$OPENCODE" \
  && npm cache clean --force

COPY --from=apps fence.sh /opt/homebot/fence.sh
# the runner (agents/runner.js) and what it runs, with what it needs to read Claude's own files and OpenCode's plugin
COPY --from=agents package.json package-lock.json /opt/homebot/agents/
RUN cd /opt/homebot/agents && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=agents runner.js git.js folder.js build.js terminal.js check.js claude.js codex-sdk-runner.js config.js ui-tools.js homebot-tools.js terminal-mcp.js opencode-trust.js library.js page.js memory.js opencode.js setup-text.js opencode-config.js opencode-config.schema.json opencode-settings.js opencode-signin.js branch-check.js hide.js pipeline-git.js pipeline-run.js spend.js prices.js archive.js forget.js safe-fs.js setup.js /opt/homebot/agents/
COPY --from=agents opencode-plugin /opt/homebot/agents/opencode-plugin
# the terminal server, started by the runner when a terminal is first asked for
COPY --from=tmuxlab package.json package-lock.json server.js /opt/homebot/tmuxlab/
COPY --from=tmuxlab lib /opt/homebot/tmuxlab/lib/
RUN cd /opt/homebot/tmuxlab && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm rebuild node-pty && npm cache clean --force
RUN echo '{"type":"module"}' > /opt/homebot/package.json \
  && git config --system credential.https://github.com.helper '!gh auth git-credential'

RUN userdel --remove node && useradd --uid 1000 --user-group --create-home --shell /bin/bash homebot
ENV HOME=/home/homebot LANG=C.UTF-8 DISABLE_AUTOUPDATER=1 NPM_CONFIG_PREFIX=/home/homebot/.local \
  PATH=/home/homebot/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /home/homebot
# Starts as root: the fence sets the network rules and drops to the workspace's user for good.
ENTRYPOINT ["/bin/sh", "/opt/homebot/fence.sh"]
CMD ["sh", "-c", "while :; do node /opt/homebot/agents/runner.js serve; sleep 1; done"]
