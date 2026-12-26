// OpenCode's model providers. Keys go into OpenCode's own credential store, everything else into its config file.
// Nothing here ever answers with a key or a header value.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loaded, scrubber } from './opencode.js';
import { createSignins } from './opencode-signin.js';
import { fail } from './check.js';

const PACKAGES = { openai: '@opencode/ai/providers/openai-compatible', anthropic: '@opencode/ai/providers/anthropic-compatible' };
const kindOf = (entry) => Object.keys(PACKAGES).find((k) => PACKAGES[k] === entry?.package);
const isCustom = (entry) => !!(kindOf(entry) && entry.settings?.baseURL);
const ID = /^[a-z0-9][\w.-]{0,63}$/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// an address can carry a password, typed in a terminal
const bare = (address) => String(address || '').replace(/^([a-z][\w+.-]*:\/\/)[^/?#\s]*@/i, '$1');

const PARTS = {
  address: 'The address is wrong', key: 'The key was refused', model: 'The model is wrong',
  quota: 'The address and key work, but the account has no quota left, or is rate limited', other: 'The provider could not answer',
};
// which part of what was typed made OpenCode's request fail
export function classify({ type = '', status, message = '', response } = {}) {
  if (type === 'provider.auth' || status === 401 || status === 403) return 'key';
  if (type === 'provider.quota' || status === 429) return 'quota';
  if (type === 'provider.no-route') return 'model';
  const body = response?.body || '';
  // a 404 from an API says which model it lacks; from anywhere else it is a wrong address
  if (status === 404) return body.startsWith('{') && /model/i.test(body) ? 'model' : 'address';
  if (type === 'provider.transport' || type === 'provider.invalid-output') return 'address';
  if (status === 400 && /model/i.test(message)) return 'model';
  return 'other';
}

const line = (value, what, max = 4000) => {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw fail(400, `The ${what} is not usable: one line of text.`);
  return value.trim();
};
function checkAddress(value) {
  const address = line(value, 'address', 2000).replace(/\/+$/, '');
  let url;
  try { url = new URL(address); } catch { throw fail(400, 'The address is not a web address, such as https://example.com/v1.'); }
  if (!/^https?:$/.test(url.protocol)) throw fail(400, 'The address has to start with http:// or https://.');
  if (url.username || url.password) throw fail(400, 'Leave the password out of the address: it goes in the key field.');
  return address;
}

// the address is whatever was typed in, so its answer is not taken whole on trust
async function capped(res, max) {
  const parts = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.length) > max) throw new Error('too long');
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}

export function createProviders({ oc, config, tasks = null, settle = 3000, wait = 30_000 }) {
  // a project's MCP server signs in from its own folder
  const location = (directory) => ({ directory: directory || oc.home });
  // `config` may be a workspace's, asked for over a connection: every call to it is awaited
  const entries = async () => (await config.values('')).providers || {};
  const open = async () => { const c = await oc.client(); await loaded(c, location(), oc.guard || oc.home); return c; };
  const integrations = async (c) => (await c.integration.list({ location: location() })).data;
  const credentialsOf = async (c, id) => (await c.credential.list()).filter((x) => x.integrationID === id);
  const keyMethod = (integration) => integration?.methods.find((m) => m.type === 'key');
  const checkId = (id) => { if (!ID.test(id || '')) throw fail(400, 'Unknown provider.'); return id; };
  const defaultModel = async () => { const m = (await config.values('')).model; return typeof m === 'string' ? m : m ? `${m.providerID}/${m.model}` : ''; };

  // an error from OpenCode may quote what it was given
  async function safely(secrets, work) {
    try { return await work(); }
    catch (e) { if (e.status) throw e; throw fail(502, `OpenCode: ${scrubber(secrets)(e.message)}`); }
  }

  // OpenCode reads what was just written or signed in to a moment later
  async function shown(check) {
    for (const until = Date.now() + settle; Date.now() < until && !(await check()); await sleep(200));
  }
  const signins = createSignins({ open, location, shown: (c, id) => shown(async () => (await c.model.list({ location: location() })).data.some((m) => m.providerID === id)) });

  async function list() {
    if (!oc.installed()) return { installed: false, model: '', providers: [] };
    const c = await open();
    const [{ data: listed }, { data: models }, creds, known] = await Promise.all([
      c.provider.list({ location: location() }), c.model.list({ location: location() }), c.credential.list(), integrations(c)]);
    const mine = await entries();
    const llm = new Set(known.map((k) => k.id)); // the store also keeps sign-ins of MCP servers
    const ids = [...new Set([...listed.map((p) => p.id), ...Object.keys(mine), ...creds.map((x) => x.integrationID).filter((id) => llm.has(id))])];
    const providers = ids.map((id) => {
      const entry = mine[id] || {}, custom = isCustom(entry);
      // only these fields: what OpenCode lists holds the keys and tokens themselves
      const credentials = creds.filter((x) => x.integrationID === id).map((x) => ({ id: x.id, provider: x.integrationID, label: x.label, active: x.active, type: x.value?.type }));
      const found = custom ? Object.entries(entry.models || {}).map(([m, v]) => ({ id: m, name: v?.name || m }))
        : models.filter((m) => m.providerID === id && m.enabled !== false).map((m) => ({ id: m.id, name: m.name }));
      return {
        id, name: entry.name || listed.find((p) => p.id === id)?.name || known.find((k) => k.id === id)?.name || id,
        custom, ...(custom ? { kind: kindOf(entry), address: bare(entry.settings.baseURL) } : {}),
        headers: Object.keys(entry.headers || {}), hasKey: credentials.some((x) => x.type === 'key') || !!entry.settings?.apiKey, models: found, credentials,
        editable: custom || !!keyMethod(known.find((k) => k.id === id)) || signins.methods(known.find((k) => k.id === id)).length > 0,
      };
    });
    return { installed: true, model: await defaultModel(), providers };
  }

  // the providers OpenCode knows that take a key or a sign-in; the sign-ins of MCP servers are not providers
  async function known() {
    const c = await open(), mine = await entries();
    const [all, mcp] = await Promise.all([integrations(c), c.mcp.list({ location: location() })]);
    const servers = new Set(mcp.data.map((s) => s.integrationID));
    return { providers: all.filter((i) => !isCustom(mine[i.id]) && !servers.has(i.id))
      .map((i) => ({ id: i.id, name: i.name, key: !!keyMethod(i), signins: signins.methods(i),
        fields: (keyMethod(i)?.form || []).map((f) => ({ key: f.key, title: f.title || f.key, placeholder: f.placeholder || '', required: !!f.required && !f.when })) }))
      .filter((p) => p.key || p.signins.length)
      .sort((a, b) => a.name.localeCompare(b.name)) };
  }

  // the form laid over what is saved: what will be written, and the secrets it uses
  async function plan(c, form) {
    const mine = await entries(), custom = form.custom === true;
    const id = form.id ? checkId(form.id) : custom ? line(form.name ?? '', 'name', 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') : checkId(form.provider);
    if (!id) throw fail(400, 'Give the provider a name with some letters or digits.');
    const old = mine[id], creds = await credentialsOf(c, id), all = await integrations(c);
    // only when adding or editing: a test of what is saved has nothing typed
    const typed = form.key ? line(form.key, 'key') : '';
    const saved = creds.find((x) => x.active && x.value?.type === 'key')?.value;
    const stored = saved?.key || old?.settings?.apiKey || '';
    const wanted = form.headers && typeof form.headers === 'object' ? Object.entries(form.headers) : null;
    let entry, integration, changed = false, metadata = saved?.metadata;

    if (custom) {
      if (form.id && !isCustom(old)) throw fail(404, 'No such provider.');
      if (!form.id && (old || all.some((i) => i.id === id))) throw fail(409, `There is already a provider called ${id}. Choose another name, or edit that one.`);
      const name = line(form.name ?? '', 'name', 60);
      if (!name) throw fail(400, 'Give the provider a name.');
      if (!PACKAGES[form.kind]) throw fail(400, 'Choose the kind of API.');
      const address = checkAddress(form.address ?? '');
      changed = !!old && address !== old.settings.baseURL;
      if (changed && stored && !typed) throw fail(400, 'The address changed, so type the key again: a saved key is not sent to a new address.');
      const models = (Array.isArray(form.models) ? form.models : []).slice(0, 1000)
        .map((m) => [line(m?.id ?? '', 'model', 200), line(m?.name ?? '', 'model name', 200)]).filter(([m]) => m);
      const settings = { ...old?.settings, baseURL: address };
      if (typed) delete settings.apiKey; // a key written in the config would be used instead of the new one
      entry = { ...old, name, package: PACKAGES[form.kind], settings,
        models: Object.fromEntries(models.map(([m, shown]) => [m, { ...old?.models?.[m], ...(shown ? { name: shown } : {}) }])) };
    } else {
      integration = all.find((i) => i.id === id);
      if (!keyMethod(integration) || isCustom(old)) throw fail(404, 'No such provider.');
      entry = { ...old };
      const fields = keyMethod(integration).form || [];
      const said = Object.fromEntries(fields.map((f) => [f.key, form.fields?.[f.key] ? line(form.fields[f.key], f.title || f.key, 500) : saved?.metadata?.[f.key]]).filter(([, v]) => v));
      for (const f of fields) if (f.required && !f.when && !said[f.key]) throw fail(400, `Fill in ${f.title || f.key}.`);
      // such a field can decide which address the key is sent to
      changed = !!saved && fields.some((f) => said[f.key] !== saved.metadata?.[f.key]);
      if (changed && !typed) throw fail(400, 'Type the key again to change these fields.');
      metadata = Object.keys(said).length ? said : undefined;
      if (typed && entry.settings?.apiKey) { const { apiKey, ...settings } = entry.settings; entry.settings = settings; }
    }

    if (wanted) {
      const headers = Object.fromEntries(wanted.map(([name, value]) => {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(name)) throw fail(400, 'A header name has letters, digits and dashes.');
        const given = value ? line(value, 'header value') : changed ? '' : old?.headers?.[name];
        if (!given) throw fail(400, changed ? `The address changed, so type ${name} again.` : `Give ${name} a value.`);
        return [name, given];
      }));
      if (Object.keys(headers).length) entry.headers = headers; else delete entry.headers;
    } else if (changed) delete entry.headers;

    const key = typed || (changed ? '' : stored);
    const secrets = [typed, stored, ...Object.values(entry.headers || {}), ...Object.values(old?.headers || {})];
    return { id, custom, old, entry, creds, key, typed, metadata, changed, secrets };
  }

  // a test or a read with only an id is of what is saved
  async function current(c, form) {
    if ('custom' in form || 'provider' in form) return plan(c, form);
    const id = checkId(form.id), old = (await entries())[id], creds = await credentialsOf(c, id);
    const active = creds.find((x) => x.active);
    if (active && active.value?.type !== 'key') throw fail(409, 'A sign-in cannot be tested here. Start a chat to try it.');
    const key = active?.value.key || old?.settings?.apiKey || '';
    return { id, custom: isCustom(old), old, entry: { ...old }, creds, key, metadata: active?.value.metadata, secrets: [key, ...Object.values(old?.headers || {})] };
  }

  async function save(form) {
    const c = await open();
    const p = await plan(c, form);
    return safely(p.secrets, async () => {
      if (!p.custom && !p.typed && !p.creds.length) throw fail(400, 'Type the key.');
      if (p.custom && !Object.keys(p.entry.models).length) throw fail(400, 'Add at least one model.');
      const at = ['providers', p.id];
      let changes;
      if (p.custom && !p.old) changes = [[at, p.entry]];
      else {
        const old = p.old || {}, differs = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
        // one setting at a time, so comments and settings the form does not know about stay
        changes = ['name', 'package', 'headers'].filter((k) => differs(old[k], p.entry[k])).map((k) => [[...at, k], p.entry[k]]);
        if (old.settings?.baseURL !== p.entry.settings?.baseURL) changes.push([[...at, 'settings', 'baseURL'], p.entry.settings.baseURL]);
        if (old.settings?.apiKey && !p.entry.settings?.apiKey) changes.push([[...at, 'settings', 'apiKey'], undefined]);
        if (p.custom) {
          for (const m of Object.keys(old.models || {})) if (!p.entry.models[m]) changes.push([[...at, 'models', m], undefined]);
          for (const [m, v] of Object.entries(p.entry.models)) {
            if (!old.models?.[m]) changes.push([[...at, 'models', m], v]);
            else if (differs(old.models[m], v)) changes.push([[...at, 'models', m, 'name'], v.name]);
          }
        }
      }
      if (changes.length) await config.editMany('', changes);
      const fields = p.metadata && JSON.stringify(p.metadata) !== JSON.stringify(p.creds.find((x) => x.active)?.value.metadata);
      if (p.typed || (fields && p.key)) {
        await c.credential.create({ integrationID: p.id, label: 'Homebot', value: { type: 'key', key: p.key, ...(p.metadata ? { metadata: p.metadata } : {}) } });
        // the key it replaces goes; after a new address every old one goes, so none can be switched back to and sent there
        for (const x of p.creds) if ((x.active && x.value?.type === 'key') || p.changed) await c.credential.remove({ credentialID: x.id });
      }
      const first = p.custom ? Object.keys(p.entry.models)[0] : '';
      await shown(async () => (await c.model.list({ location: location() })).data.some((m) => m.providerID === p.id && (!first || m.id === first)));
      return { id: p.id };
    });
  }

  // one small real request, from an OpenCode of its own: nothing is saved, and this one's log never sees the key
  async function tryOut(p, model) {
    if (!oc.sandbox) throw fail(501, 'A provider cannot be tested in a workspace. Save it and start a chat to try it.');
    // under your own folder: OpenCode reads config from every folder above, and anyone can write to /tmp
    const parent = path.join(oc.home || os.homedir(), '.local/share/homebot/provider-tests');
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    fs.chmodSync(parent, 0o700);
    const home = fs.mkdtempSync(path.join(parent, 'test-'));
    let sandbox;
    try {
      const dir = path.join(home, '.config/opencode');
      fs.mkdirSync(dir, { recursive: true });
      const entry = { ...p.entry };
      if (model && p.custom) entry.models = { ...entry.models, [model]: entry.models?.[model] || {} };
      // no title: that would be a second request
      fs.writeFileSync(path.join(dir, 'opencode.jsonc'), JSON.stringify({ agents: { title: { disabled: true } }, providers: { [p.id]: entry } }), { mode: 0o600 });
      sandbox = oc.sandbox(home);
      const c = await sandbox.client(), there = { directory: home };
      await loaded(c, there, oc.guard || oc.home);
      if (p.key && p.key !== entry.settings?.apiKey) await c.credential.create({ integrationID: p.id, value: { type: 'key', key: p.key, ...(p.metadata ? { metadata: p.metadata } : {}) } });
      let found;
      for (const until = Date.now() + 5000; ; await sleep(100)) {
        const all = (await c.model.list({ location: there })).data.filter((m) => m.providerID === p.id && m.enabled !== false);
        const price = (m) => m.cost?.[0]?.input ?? Infinity;
        found = model ? all.find((m) => m.id === model) : p.custom ? all.find((m) => m.id === Object.keys(entry.models || {})[0])
          : all.filter((m) => m.capabilities?.tools !== false).sort((a, b) => price(a) - price(b))[0] || all[0];
        if (found || Date.now() > until) break;
      }
      if (!found) return { ok: false, part: 'model', message: model ? 'OpenCode has no such model at this provider.' : 'There is no model to test with.' };
      const session = await c.session.create({ location: there, model: { providerID: p.id, id: found.id }, permissions: [{ action: '*', resource: '*', effect: 'deny' }] });
      let done, timer, stop;
      const over = new Promise((ok) => { done = ok; timer = setTimeout(() => ok({ type: 'provider.transport', message: 'No answer came.' }), wait); });
      // the first retry already says what is wrong
      stop = sandbox.subscribe(({ type, data }) => {
        if (data?.sessionID !== session.id) return;
        if (type === 'session.execution.succeeded') done(null);
        else if (['session.execution.failed', 'session.execution.interrupted', 'session.retry.scheduled'].includes(type)) done(data.error || {});
      });
      try {
        await c.session.prompt({ sessionID: session.id, text: 'Reply with OK.' });
        const error = await over;
        if (!error) return { ok: true, model: found.id, message: `It works: ${found.name || found.id} answered.` };
        const part = classify(error);
        return { ok: false, part, model: found.id, message: `${PARTS[part]}: ${error.message || 'no reason was given.'}` };
      } finally { clearTimeout(timer); stop(); }
    } finally {
      await sandbox?.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  }

  return {
    signins,
    list,
    known,
    save,
    async test(form) {
      const c = await open();
      const p = await current(c, form);
      const scrub = scrubber(p.secrets);
      const result = await safely(p.secrets, () => tryOut(p, form.model ? line(form.model, 'model', 200) : ''));
      return { ...result, message: scrub(result.message).slice(0, 600) };
    },
    // the models an address lists, so they need not be typed
    async readModels(form) {
      const c = await open();
      const p = await current(c, { ...form, custom: true });
      const address = p.entry.settings.baseURL;
      const auth = !p.key ? {} : form.kind === 'anthropic' ? { 'x-api-key': p.key } : { authorization: `Bearer ${p.key}` };
      let res, data;
      try {
        // no redirects: they would take the key to another address
        res = await fetch(`${address}/models`, { headers: { ...p.entry.headers, ...auth, ...(form.kind === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}) }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      } catch (e) { throw fail(502, `The address is wrong: cannot connect (${scrubber(p.secrets)(e.cause?.code || e.name)}).`); }
      if (res.status === 401 || res.status === 403) throw fail(502, `The key was refused (${res.status}).`);
      try { data = res.ok && JSON.parse(await capped(res, 5 * 1024 * 1024)).data; } catch {}
      if (!Array.isArray(data)) throw fail(502, `The address has no model list (it answered ${res.status}). Check it, or type the models in.`);
      return { models: data.filter((m) => typeof m?.id === 'string').slice(0, 500).map((m) => ({ id: m.id, name: String(m.display_name || m.name || '') })).sort((a, b) => a.id.localeCompare(b.id)) };
    },
    // what would be left without a model
    async uses(id) {
      checkId(id);
      const c = await open(), found = [], on = (model) => typeof model === 'string' && model.startsWith(`${id}/`);
      const settings = await config.values(''), model = await defaultModel();
      if (model.startsWith(`${id}/`)) found.push(`the default model (${model.slice(id.length + 1)})`);
      for (const [name, agent] of Object.entries(settings.agents || {})) if (on(agent?.model) || agent?.model?.providerID === id) found.push(name === 'title' ? 'the small model' : `the agent “${name}”`);
      let page = await c.session.list({ limit: 100, parentID: null, order: 'desc' });
      for (;;) {
        for (const s of page.data) if (s.model?.providerID === id) found.push(`chat “${s.title || 'Conversation'}”`);
        if (!page.data.length || !page.cursor?.next) break;
        page = await c.session.list({ limit: 100, cursor: page.cursor.next });
      }
      for (const w of tasks?.view().workflows || []) for (const n of w.nodes) if (n.provider === 'opencode' && on(n.model)) found.push(`step “${n.name}” of workflow “${w.name}”`);
      return { uses: found };
    },
    async remove(id) {
      checkId(id);
      const c = await open();
      return safely([], async () => {
        if ((await entries())[id]) await config.editMany('', [[['providers', id], undefined]]);
        for (const x of await credentialsOf(c, id)) await c.credential.remove({ credentialID: x.id });
        await shown(async () => !(await c.provider.list({ location: location() })).data.some((p) => p.id === id));
        return {};
      });
    },
    async setDefault(model) {
      if (model && !/^[^/\s#]+\/[^\s#]+$/.test(model)) throw fail(400, 'Choose a model.');
      await config.editMany('', [[['model'], model || undefined]]);
      return {};
    },
  };
}
