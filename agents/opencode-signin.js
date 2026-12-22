// Signing in to a provider with an account, through OpenCode's `integration` API. OpenCode keeps what it gets.
// A pasted code or address is a secret: it goes to OpenCode and nowhere else.
import { scrubber } from './opencode.js';
import { fail } from './check.js';

const KINDS = ['oauth', 'command', 'external'];
// the ones that work from a browser on another machine; OpenCode does not mark them
const byDevice = (m) => /device|headless/i.test(`${m.id} ${m.label}`);
const webAddress = (value) => (/^https?:\/\//i.test(value || '') ? value : '');
// without paste, a sign-in that comes back to this machine needs its browser here
const loopback = (url) => {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(new URL(url).searchParams.get('redirect_uri')).hostname); } catch { return false; }
};
// the parts of a pasted address that could turn up again on their own
function partsOf(code) {
  try { const u = new URL(code); return [code, ...u.searchParams.values(), ...new URLSearchParams(u.hash.slice(1)).values()]; }
  catch { return [code, ...code.split('#')]; }
}

const field = (f) => ({
  key: f.key, type: f.type, title: f.title || f.key, description: f.description || '', placeholder: f.placeholder || '', required: !!f.required,
  ...(f.options ? { options: f.options } : {}), ...(f.when ? { when: f.when } : {}), ...(f.default !== undefined ? { default: f.default } : {}),
  ...(f.custom ? { custom: true } : {}), ...(f.url ? { url: webAddress(f.url) } : {}),
});

// only what the form asks for, and shows, is passed on
function answersFor(method, given = {}) {
  const fields = method.form || [], answers = {};
  const shown = (f) => (f.when || []).every((w) => ((answers[w.key] ?? fields.find((x) => x.key === w.key)?.default) === w.value) === (w.op === 'eq'));
  for (const f of fields) {
    if (f.hidden || f.type === 'external' || !shown(f)) continue;
    let v = given?.[f.key];
    if (typeof v === 'string') v = v.trim();
    if (v === undefined || v === '') { if (f.required && f.default === undefined) throw fail(400, `Fill in ${f.title || f.key}.`); continue; }
    const ok = f.type === 'boolean' ? typeof v === 'boolean' : f.type === 'number' || f.type === 'integer' ? Number.isFinite(v = Number(v))
      : f.type === 'multiselect' ? Array.isArray(v) && v.every((x) => typeof x === 'string') : typeof v === 'string' && v.length <= 2000 && !/[\x00-\x1f\x7f]/.test(v);
    if (!ok) throw fail(400, `${f.title || f.key} is not usable.`);
    answers[f.key] = v;
  }
  return answers;
}

// the ways to sign in that an integration lists, device codes first
export const signinMethods = (integration) => (integration?.methods || []).filter((m) => KINDS.includes(m.type))
  .sort((a, b) => byDevice(b) - byDevice(a))
  .map((m) => ({ id: m.id, type: m.type, label: m.label, fields: (m.form || []).filter((f) => !f.hidden).map(field), ...(m.command ? { command: m.command } : {}) }));

export function createSignins({ open, location, shown }) {
  const pasted = new Map(); // attempt → what was pasted, to scrub from later messages

  const words = (text, secrets) => scrubber(secrets)(text).slice(0, 600);
  async function ask(secrets, work) {
    try { return await work(); }
    catch (e) { if (e.status) throw e; throw fail(400, `OpenCode: ${words(e.message, secrets)}`); }
  }
  const attemptIn = (c, { provider, attemptID, type, directory }) => {
    if (typeof provider !== 'string' || typeof attemptID !== 'string') throw fail(400, 'Unknown sign-in.');
    return [type === 'command' ? c.integration.command : c.integration.oauth, { integrationID: provider, attemptID, location: location(directory) }];
  };
  const gone = (e) => /not found/i.test(`${e._tag || ''} ${e.message}`);

  async function account(c, id) {
    if (!(await c.credential.list()).some((x) => x.id === id)) throw fail(404, 'No such account.');
  }

  return {
    methods: signinMethods,
    async start({ provider, method, answers, command, label, directory }) {
      const c = await open();
      const integration = (await c.integration.list({ location: location(directory) })).data.find((i) => i.id === provider);
      const found = integration?.methods.find((m) => KINDS.includes(m.type) && m.id === method);
      if (!found) throw fail(404, 'No such sign-in.');
      const input = { integrationID: provider, methodID: method, location: location(directory), ...(typeof label === 'string' && label.trim() ? { label: label.trim().slice(0, 60) } : {}) };
      return ask([], async () => {
        if (found.type === 'command') {
          // what runs is what was shown
          if (JSON.stringify(command) !== JSON.stringify(found.command)) throw fail(409, 'This sign-in runs a command on the server: look at it and agree first.');
          const { data } = await c.integration.command.connect(input);
          return { attemptID: data.attemptID, type: 'command', mode: 'auto', expires: data.time.expires };
        }
        const given = answersFor(found, answers);
        const full = { ...input, ...(Object.keys(given).length ? { answer: given } : {}) };
        if (found.type === 'external') { await c.integration.connect.external(full); await shown(c, provider); return { done: true }; }
        const { data } = await c.integration.oauth.connect(full);
        return {
          attemptID: data.attemptID, type: 'oauth', url: webAddress(data.url), instructions: data.instructions || '', mode: data.mode,
          paste: !!data.paste, notice: data.notice || '', serverOnly: data.mode === 'auto' && !data.paste && loopback(data.url), expires: data.time.expires,
        };
      });
    },
    async status(form) {
      const c = await open(), [api, at] = attemptIn(c, form), secrets = pasted.get(form.attemptID);
      let data;
      try { ({ data } = await api.status(at)); }
      catch (e) {
        if (gone(e)) return { status: 'failed', message: 'This sign-in is no longer running. Start it again.' };
        throw fail(502, `OpenCode: ${words(e.message, secrets)}`);
      }
      if (data.status !== 'pending') pasted.delete(form.attemptID);
      if (data.status === 'complete') await shown(c, at.integrationID);
      const message = data.status === 'expired' ? 'The sign-in took too long. Start it again.' : data.message ? words(data.message, secrets) : '';
      return { status: data.status, ...(message ? { message } : {}) };
    },
    async complete({ code, ...form }) {
      const c = await open(), [api, at] = attemptIn(c, form);
      if (typeof code !== 'string' || !code.trim() || code.length > 8000 || /[\x00-\x1f\x7f]/.test(code.trim())) throw fail(400, 'Paste the code or the address, on one line.');
      const secrets = partsOf(code.trim());
      pasted.set(form.attemptID, secrets);
      while (pasted.size > 20) pasted.delete(pasted.keys().next().value);
      await ask(secrets, () => api.complete({ ...at, code: code.trim() }));
      return {};
    },
    async cancel(form) {
      const c = await open(), [api, at] = attemptIn(c, form);
      pasted.delete(form.attemptID);
      try { await api.cancel(at); } catch (e) { if (!gone(e)) throw fail(502, `OpenCode: ${words(e.message)}`); }
      return {};
    },
    async activate(id) {
      const c = await open();
      await account(c, id);
      await ask([], () => c.credential.activate({ credentialID: id }));
      return {};
    },
    async removeAccount(id) {
      const c = await open();
      await account(c, id);
      await ask([], () => c.credential.remove({ credentialID: id }));
      return {};
    },
  };
}
