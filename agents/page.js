// An HTML file shown in the app. It runs in a sandbox with no sign-in of its own, so it cannot fetch the
// files beside it: they are put into the page here.
import fs from 'node:fs/promises';
import path from 'node:path';

const TYPES = {
  '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
};
// bytes per file, characters put into one page, how deep stylesheets may take in stylesheets, files looked at
const ONE = 5_000_000, ALL = 20_000_000, DEEP = 4, MANY = 2000;

async function replaceAsync(text, pattern, fn) {
  const made = [];
  for (const match of text.matchAll(pattern)) made.push(await fn(match));
  let i = 0;
  return text.replace(pattern, () => made[i++]);
}

// shortcut: only src, stylesheet/icon links and url() are followed, not imports between scripts or links to other
// pages; serve the folder under a short-lived address if sites with several pages are needed
export async function selfContained(html, folder) {
  const top = await fs.realpath(folder);
  let total = 0, looked = 0;
  const unfit = new Set(); // read once and found not to fit: not read again
  // the data: form of a file the page names, or '' when it is not one to take in
  async function embed(name, from, chain = []) {
    if (!name || /^([a-z][a-z\d+.-]*:|\/|#|\?)/i.test(name) || ++looked > MANY) return '';
    try {
      const file = await fs.realpath(path.resolve(from, decodeURIComponent(name.split(/[?#]/)[0])));
      const type = TYPES[path.extname(file).toLowerCase()];
      const inside = path.relative(top, file);
      // the page's own folder and below, nothing hidden: a page must not be able to pull in other files of yours
      if (!type || !inside || inside.startsWith('..') || path.isAbsolute(inside) || inside.split(path.sep).some((part) => part.startsWith('.'))) return '';
      // a stylesheet that leads back to itself, or goes too deep, stays as written
      if (chain.includes(file) || chain.length >= DEEP || unfit.has(file)) return '';
      const { size } = await fs.stat(file);
      if (size > ONE || total + size > ALL) return '';
      let bytes = await fs.readFile(file);
      if (type === 'text/css') bytes = Buffer.from(await urls(bytes.toString(), path.dirname(file), [...chain, file]));
      const data = `data:${type};base64,${bytes.toString('base64')}`;
      if (total + data.length > ALL) { unfit.add(file); return ''; }
      total += data.length;
      return data;
    } catch { return ''; }
  }
  // Every pattern here reads the text once: a match that has begun cannot fail and be tried again from further on
  const urls = (css, from, chain) => replaceAsync(css, /url\(\s*(?:"([^"]{1,2000})"|'([^']{1,2000})'|([^\s"'()]{1,2000}))\s*\)/gi, async ([whole, double, single, bare]) => {
    const data = await embed(double ?? single ?? bare, from, chain);
    return data ? `url("${data}")` : whole;
  });

  const tagged = await replaceAsync(html, /<(img|script|source|video|audio|link)\b[^>]*(?:>|$)/gi, async ([tag, element]) => {
    if (element.toLowerCase() === 'link' && !/\brel\s*=\s*["']?(stylesheet|icon|shortcut icon)\b/i.test(tag)) return tag;
    return replaceAsync(tag, /(\s(?:src|href|poster)\s*=\s*)(["'])(.*?)\2/gi, async ([whole, lead, , name]) => {
      const data = await embed(name, top);
      return data ? `${lead}"${data}"` : whole;
    });
  });
  return replaceAsync(tagged, /(<style\b[^>]*(?:>|$))([\s\S]*?)(<\/style>|$)/gi, async ([, open, css, close]) => open + await urls(css, top) + close);
}

// For a preview kept off the internet: the one way out a policy cannot close in every browser is taken from the page's
// own window, before anything of the page runs. Not a wall: a frame the page makes has its own window.
const NO_RTC = "<script>for(const n of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel'])Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false})</script>";
export function offline(html) {
  const [lead] = /^\uFEFF?(?:\s|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>)?/i.exec(html);
  return lead + NO_RTC + html.slice(lead.length);
}

// allow-scripts without allow-same-origin: it runs, but as a stranger to Homebot. It loads nothing from the
// internet unless you ask. This is not a promise that a page can send nothing out: not every browser lets a
// policy close every way (WebRTC), so preview only files you would trust with what lies beside them.
export function pagePolicy(online) {
  const net = online ? ' https:' : '';
  return ['sandbox allow-scripts', "default-src 'none'", ...(online ? [] : ["webrtc 'block'"]),
    `script-src 'unsafe-inline' 'unsafe-eval' data: blob:${net}`, `style-src 'unsafe-inline' data:${net}`,
    `img-src data: blob:${net}`, `font-src data:${net}`, `media-src data: blob:${net}`,
    ...(online ? ['connect-src https:'] : [])].join('; ');
}
