# The image of the benchmark copy's agent service, terminal server, seeding and load: their packages only. The code is
# mounted from this checkout, so what is measured is what is checked out.
FROM node:24-bookworm-slim AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY agents/package.json agents/package-lock.json /agents/
RUN cd /agents && npm ci --omit=dev --omit=optional --no-audit --no-fund
COPY tmuxlab/package.json tmuxlab/package-lock.json /tmuxlab/
RUN cd /tmuxlab && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm rebuild node-pty

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends tmux git procps && rm -rf /var/lib/apt/lists/*
# one /node_modules for both, found from anywhere under /src
COPY --from=deps /tmuxlab/node_modules /node_modules
COPY --from=deps /agents/node_modules /node_modules
