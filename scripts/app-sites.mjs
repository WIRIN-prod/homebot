// The addresses Caddy serves apps on, as a line for .env: for every address of Homebot's, a port for each app, and
// for every name, <app>.<name> too. Run it again after changing HOMEBOT_SITES or HOMEBOT_APP_PORTS:
//   sed -i '/^HOMEBOT_APP_SITES=/d' .env && node --env-file=.env scripts/app-sites.mjs >> .env && docker compose up -d caddy
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { appPorts } from '../agents/app-box.js';

export function appSites(homebot, ports, domain = '') {
  if (domain) { const at = new URL(`https://${domain}`); return `https://*.${at.hostname}:${at.port || 443}`; }
  const sites = [];
  for (const url of homebot.split(/[\s,]+/).filter(Boolean).map((s) => new URL(s))) {
    const host = url.hostname;
    if (!isIP(host.replace(/^\[|\]$/g, ''))) sites.push(`https://*.${host}:${url.port || 443}`);
    sites.push(...ports.map((port) => `https://${host}:${port}`));
  }
  return [...new Set(sites)].join(', ');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(`HOMEBOT_APP_SITES=${appSites(process.env.HOMEBOT_SITES || 'https://homebot.local:18443', appPorts(), process.env.HOMEBOT_APP_DOMAIN)}`);
}
