// What the permission and ownership check of one request costs on the seeded database (the design note: p95 ≤ 20 ms).
import { createAccess } from '/src/agents/access.js';
import { createDb } from '/src/agents/db.js';
import { roleFor } from '/src/agents/permissions.js';

const db = createDb('postgres://homebot:bench-db-password@127.0.0.1:5432/homebot');
const access = createAccess({ db, workspace: {} });
const people = await db.service(async (c) => (await c.query('select distinct user_id as id, org_id from chats')).rows);
const times = [];
for (let n = 0; n < 200; n++) {
  const p = people[(n * 7) % people.length], who = { org: p.org_id, user: p.id };
  const start = performance.now();
  await roleFor(db, who);
  await access(who);
  times.push(performance.now() - start);
}
times.sort((a, b) => a - b);
console.log(JSON.stringify({ n: times.length, p50: Math.round(times[100]), p95: Math.round(times[190]), p99: Math.round(times[198]) }));
await db.close();
