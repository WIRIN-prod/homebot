// What keeps a Mermaid diagram from loading anything from outside. The page's security policy is the real wall
// (img-src, font-src, connect-src); these two checks are the first filters in front of it.

// The source: Mermaid fetches some things while it lays out, before anything is drawn (a shape's img: at once).
// Refused: img: in any spelling, escapes in shape data or style lines, web addresses, url(), image-set, @import,
// @font-face, themeCSS, %%{ }%% and frontmatter config: settings, and click lines.
// Kept the same as OUTSIDE in agents/ui-tools.js.
export const OUTSIDE = /\bimg["']?\s*:|\?\s*["']?img\b|@\{[\s\S]*?(\bimg\b|\\)|:\/\/|url\s*\(|image-set|@import|@font-face|themeCSS|%%\{|^\s*config\s*:|^\s*(style|classDef|linkStyle)\b[^\n]*\\|^\s*click\s/im;

const css = (v) => /@import|@font-face|\\/i.test(v) || /url\s*\(\s*(?!['"]?#)/i.test(v);
// The drawing, parsed but not yet shown: '' when it is safe to insert, else what is wrong.
// doc is a parsed document (DOMParser), or anything with querySelectorAll('*') giving elements.
export function svgOutside(doc) {
  for (const el of doc.querySelectorAll('*')) {
    const tag = el.localName.toLowerCase();
    if (['image', 'img', 'script', 'iframe', 'object', 'embed', 'audio', 'video', 'link', 'feimage'].includes(tag)) return `a <${tag}> element`;
    if (tag === 'style' && css(el.textContent)) return 'a style that loads or escapes';
    for (const { name, value } of el.attributes) {
      const n = name.toLowerCase();
      if (n.startsWith('on')) return `an ${n} handler`;
      if ((n === 'href' || n.endsWith(':href') || n === 'src') && !value.trim().startsWith('#')) return 'a link outside the drawing';
      if (n === 'style' ? css(value) : /url\s*\(\s*(?!['"]?#)/i.test(value)) return 'a url() outside the drawing';
    }
  }
  return '';
}
