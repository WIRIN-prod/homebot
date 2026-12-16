// The UI tools the model fills with data (never markup): their schemas and limits, checked here, in the service, not in the page.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const text = z.string().max(4000);
const label = z.string().min(1).max(200);
const MB2 = 2 * 1024 * 1024;

const SCHEMAS = {
  show_image: ['Show pictures in the chat. src is a file in the chat folder or uploads, or a data:image/(png|jpeg|gif|webp);base64 URL up to 2 MB. Put web images in the text as links.',
    z.strictObject({ images: z.array(z.strictObject({ src: z.string().min(1).max(Math.ceil(MB2 / 3) * 4 + 40), caption: text.optional() })).min(1).max(12) })],
  show_diagram: ['Draw a Mermaid diagram in the chat instead of describing it in text.', z.strictObject({ source: z.string().min(1).max(20000), title: text.optional() })],
  show_table: ['Show a table in the chat instead of a Markdown table.', z.strictObject({ columns: z.array(label).min(1).max(10), rows: z.array(z.array(z.union([text, z.number()])).max(10)).max(50), caption: text.optional() })],
  show_chart: ['Show a bar, line or pie chart. labels name the points; each series has one value per label.',
    z.strictObject({ type: z.enum(['bar', 'line', 'pie']), title: text.optional(), labels: z.array(label).max(50), series: z.array(z.strictObject({ name: label, values: z.array(z.number()).max(50) })).min(1).max(6) })],
  show_card: ['Show a short summary card: a title, a body (Markdown), facts, and links to files.',
    z.strictObject({ title: text, body: text.optional(), facts: z.array(z.strictObject({ label, value: text })).max(20).optional(), links: z.array(z.strictObject({ label, path: text })).max(10).optional() })],
  ask_choice: ['Use ask_choice instead of listing options in text when you need the user to pick. Waits for the answer.',
    z.strictObject({ question: text, options: z.array(label).min(2).max(8), multiple: z.boolean().optional(), other: z.boolean().optional() })],
  ask_confirm: ['Ask the user a yes or no question with your own button labels. Waits for the answer.', z.strictObject({ question: text, detail: text.optional(), yes: label.optional(), no: label.optional() })],
  ask_form: ['Ask for a few values at once in a small form (up to 6 fields). Waits for the answer.',
    z.strictObject({ title: text.optional(), fields: z.array(z.strictObject({ name: z.string().min(1).max(100), label, type: z.enum(['text', 'number', 'select', 'toggle']), options: z.array(label).max(20).optional(),
      default: z.union([text, z.number(), z.boolean()]).optional(), required: z.boolean().optional() })).min(1).max(6) })],
};

export const TOOLS_UI = Object.entries(SCHEMAS).map(([name, [description, schema]]) => {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema);
  return { name, description, inputSchema };
});
export const UI_NAMES = new Set(Object.keys(SCHEMAS));

// Mermaid fetches some things by itself even at its strict level (a shape's img: is loaded at once): a diagram may not
// name anything outside it. Kept the same as OUTSIDE in lib/diagram.js, which the page checks again before drawing.
const OUTSIDE = /\bimg["']?\s*:|\?\s*["']?img\b|@\{[\s\S]*?(\bimg\b|\\)|:\/\/|url\s*\(|image-set|@import|@font-face|themeCSS|%%\{|^\s*config\s*:|^\s*(style|classDef|linkStyle)\b[^\n]*\\|^\s*click\s/im;
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]*={0,2})$/;
// what a call needs beyond its schema: pictures only from files or small data: images
function extra(tool, data) {
  // all data: images in one call together, so the request fits the route's body limit
  if (tool === 'show_image' && data.images.reduce((n, { src }) => n + (src.startsWith('data:') ? src.length : 0), 0) > MB2 * 4 / 3 + 1000) return 'data: images can be up to 2 MB in total per call. Send more calls, or use files from the chat folder.';
  if (tool === 'show_image') for (const { src } of data.images) {
    if (src.startsWith('data:')) {
      const m = DATA_IMAGE.exec(src);
      if (!m) return 'A data: image must be data:image/(png|jpeg|gif|webp);base64.';
      if (Math.floor(m[2].length * 3 / 4) - (m[2].match(/=*$/)[0].length) > MB2) return 'A data: image can be up to 2 MB.';
    } else if (/^[a-z][\w+.-]*:/i.test(src)) return 'Images must be files in the chat folder or uploads, or data: images. Put web images in your text as links.';
    else if (src.length > 4000) return 'An image path can be up to 4000 characters.';
  }
  if (tool === 'show_diagram' && OUTSIDE.test(data.source)) return 'A diagram cannot point outside itself: no img: shapes, escapes in shape data or style lines, web addresses, url(), image-set, @import, @font-face, themeCSS, %%{ }%% or frontmatter config: settings, or click lines.';
  if (tool === 'ask_form') for (const f of data.fields) if (f.type === 'select' && !(f.options?.length >= 1)) return `The select field “${f.name}” needs options.`;
  return '';
}

// schema and limits, pure: { data } or { error } that tells the model the limit
export function check(tool, args) {
  if (!SCHEMAS[tool]) return { error: `Unknown UI tool “${tool}”.` };
  const r = SCHEMAS[tool][1].safeParse(args);
  if (!r.success) return { error: r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') };
  const error = extra(tool, r.data);
  return error ? { error } : { data: r.data };
}

// file pictures resolve to their real path, which must sit inside the chat folder or uploads (a symlink out is refused)
export function imagePaths(data, { cwd, uploads }) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  const roots = [cwd, uploads].filter(Boolean).map(real).filter(Boolean);
  const images = [];
  for (const image of data.images) {
    if (image.src.startsWith('data:')) { images.push(image); continue; }
    const file = real(path.resolve(cwd, image.src));
    if (!file || !roots.some((r) => file.startsWith(r + path.sep)) || !fs.statSync(file).isFile()) return { error: `Image not found in the chat folder or uploads: ${image.src}` };
    images.push({ ...image, src: file });
  }
  return { data: { ...data, images } };
}

// an answer to an ask_* element, held to that element's own options and fields: { text } for the model, or { error }
export function checkAnswer(tool, data, reply) {
  const plain = (v) => typeof v === 'string' && v.trim() && v.length <= 4000;
  if (tool === 'ask_choice') {
    const c = reply.choice;
    if (!Array.isArray(c) || !c.length || !c.every(plain) || new Set(c).size !== c.length) return { error: 'Pick an option.' };
    if (c.length > 1 && !data.multiple) return { error: 'Pick only one option.' };
    if (c.filter((x) => !data.options.includes(x)).length > (data.other ? 1 : 0)) return { error: 'That option was not offered.' };
    return { text: JSON.stringify({ choice: c }) };
  }
  if (tool === 'ask_confirm') return typeof reply.confirmed === 'boolean' ? { text: JSON.stringify({ confirmed: reply.confirmed }) } : { error: 'Answer yes or no.' };
  if (tool === 'ask_form') {
    const given = reply.fields;
    if (!given || typeof given !== 'object' || Array.isArray(given)) return { error: 'Fill in the form.' };
    const known = new Map(data.fields.map((f) => [f.name, f]));
    const stray = Object.keys(given).find((k) => !known.has(k));
    if (stray) return { error: `The form has no field “${stray}”.` };
    const fields = Object.create(null); // a field may be called __proto__ or constructor
    for (const f of data.fields) {
      const v = Object.hasOwn(given, f.name) ? given[f.name] : undefined;
      if (v === undefined || v === null || v === '') { if (f.required) return { error: `“${f.name}” is required.` }; continue; }
      const ok = { text: typeof v === 'string' && v.length <= 4000, number: typeof v === 'number' && Number.isFinite(v), select: f.options?.includes(v), toggle: typeof v === 'boolean' }[f.type];
      if (!ok) return { error: `“${f.name}” is not a valid ${f.type === 'select' ? 'option' : f.type}.` };
      fields[f.name] = v;
    }
    return { text: JSON.stringify({ fields }) };
  }
  return { error: 'That element does not take answers.' };
}
