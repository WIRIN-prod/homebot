// The UI tools the model fills with data (never markup): their schemas and limits, checked here, in the service, not in the page.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const text = z.string().max(4000);
const label = z.string().min(1).max(200);
// a button or field label becomes the user's own message: it must read as it looks
const plain = (s) => s.refine((v) => !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(v), 'No control or text-direction characters.');
const answer = plain(label);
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
  ask_choice: ['Use ask_choice instead of listing options in text when you need the user to pick. It does not wait: end your turn after it, and the answer comes as the user’s next message.',
    z.strictObject({ question: text, options: z.array(answer).min(2).max(8), multiple: z.boolean().optional(), other: z.boolean().optional() })],
  ask_confirm: ['Ask the user a yes or no question with your own button labels. It does not wait: end your turn after it, and the answer comes as the user’s next message.', z.strictObject({ question: text, detail: text.optional(), yes: answer.optional(), no: answer.optional() })],
  ask_form: ['Ask for a few values at once in a small form (up to 6 fields). It does not wait: end your turn after it, and the answers come as the user’s next message, one “Label: value” line per field.',
    z.strictObject({ title: text.optional(), fields: z.array(z.strictObject({ name: z.string().min(1).max(100), label: answer, type: z.enum(['text', 'number', 'select', 'toggle']), options: z.array(answer).max(20).optional(),
      default: z.union([text, z.number(), z.boolean()]).optional(), required: z.boolean().optional() })).min(1).max(6) })],
};

export const TOOLS_UI = Object.entries(SCHEMAS).map(([name, [description, schema]]) => {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema);
  return { name, description, inputSchema };
});
export const UI_NAMES = new Set(Object.keys(SCHEMAS));

// the app tools the page draws too: the build's progress, then the new app
const APP_UI = { app_test: 'app_build', app_create: 'app_ready' };
export const appUi = (tool, input) => (Object.hasOwn(APP_UI, tool) && typeof input?.id === 'string' ? { ui: { tool: APP_UI[tool], data: { id: input.id } } } : {});
// what an ask_* tool returns: the element is shown and the model's turn should end, since the answer arrives as the user's next message
// the mark workspace.js puts last on a message an act element sent (lib/chat.js splitAnswer reads it on the page)
export const unmarked = (text) => text.replace(/\n\n<answer-to>[\w.:-]{1,200}<\/answer-to>$/, '');
export const ASKED = 'Shown to the user. Their answer will arrive as their next message. End your turn now.';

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
// `away`: the paths are a workspace's, so nothing here looks at this server's files. Only the names are checked; the
// picture is read by the workspace's runner, which holds it to the workspace.
export function imagePaths(data, { cwd, uploads, away = false }) {
  const real = away ? (p) => path.resolve(p) : (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  const roots = [cwd, uploads].filter(Boolean).map(real).filter(Boolean);
  const images = [];
  for (const image of data.images) {
    if (image.src.startsWith('data:')) { images.push(image); continue; }
    const file = real(path.resolve(cwd, image.src));
    if (!file || !roots.some((r) => file.startsWith(r + path.sep)) || (!away && !fs.statSync(file).isFile())) return { error: `Image not found in the chat folder or uploads: ${image.src}` };
    images.push({ ...image, src: file });
  }
  return { data: { ...data, images } };
}
