// Looks for a changed or missing row in the audit log. On the server:
//   node --env-file="$HOME/.config/homebot/agents.env" agents/audit-check.js
// It proves nothing against whoever owns the database: they can rewrite the whole chain.
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const BROKEN = `
  with r as (select a.org_id, a.id, a.prev, a.hash, homebot_audit_hash(a) as real, lag(a.hash) over w as before, lead(a.id) over w as after
    from audit a window w as (partition by a.org_id order by a.id))
  select r.id, case when r.hash <> r.real then 'was changed' when r.prev <> coalesce(r.before, c.start) then 'does not follow the row before it: one is missing or was changed'
      else 'is the last, and rows after it are missing' end as why
    from r join audit_chain c using (org_id) where r.hash <> r.real or r.prev <> coalesce(r.before, c.start) or (r.after is null and r.hash <> c.last)
  union all select null, 'every row of an organisation is missing' from audit_chain c where c.last <> c.start and not exists (select 1 from audit a where a.org_id = c.org_id)
  order by 1`;

// as the database's owner, whom row-level security does not hold back
export async function checkAudit(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return (await client.query(BROKEN)).rows.map((r) => ({ id: r.id && Number(r.id), why: r.why })); }
  finally { await client.end(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Run it with --env-file="$HOME/.config/homebot/agents.env".');
    const found = await checkAudit(process.env.DATABASE_URL);
    for (const r of found) console.log(r.id ? `Row ${r.id} ${r.why}.` : `${r.why}.`);
    console.log(found.length ? `${found.length} problem(s) in the audit log.` : 'The audit log is whole.');
    process.exitCode = found.length ? 1 : 0;
  } catch (e) { console.error(e.message); process.exit(2); }
}
