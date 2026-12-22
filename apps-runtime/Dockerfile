# The one image every app runs in. An app's own packages live in its version folder, never here.
FROM node:24-trixie-slim AS node

FROM prefecthq/prefect:3-python3.12
RUN apt-get update && apt-get install -y --no-install-recommends iptables && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY python/ /opt/homebot/
COPY node/ /opt/homebot/
ENV PYTHONPATH=/opt/homebot PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
USER 1000:1000
WORKDIR /app
EXPOSE 8000
# the base image's entrypoint installs packages at start; an app's start must not
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["python", "/opt/homebot/runner.py"]
