import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { route } from '../../../lib/auth';
import { classify, OMIT_DIRS, resolveInside } from '../../../lib/files';
import { skipInSearch } from '../../../lib/whole-disk';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('files', async (request) => {
  const query = (new URL(request.url).searchParams.get('q') || '').trim().toLocaleLowerCase();
  if (query.length < 2) return NextResponse.json({ results: [], scanned: 0 });
  if (query.length > 100) return NextResponse.json({ error: 'Search is too long.' }, { status: 400 });
  try {
    const { root } = await resolveInside('');
    // over the whole server, your own files come first: the limits below may stop it before the end
    const hostRoot = process.env.HOST_DOCS_ROOT || '';
    const home = hostRoot === '/';
    const queue = [home ? { absolute: path.join(root, 'home'), relative: 'home' } : { absolute: root, relative: '' }];
    let rest = home;
    const results = [];
    let scanned = 0;
    const maxDirectories = 12_000;
    const deadline = Date.now() + 6_000;
    while ((queue.length || (rest && (rest = false, queue.push({ absolute: root, relative: '' })))) && scanned < maxDirectories && Date.now() < deadline && results.length < 120) {
      const directory = queue.shift();
      let entries;
      try { entries = await fs.readdir(directory.absolute, { withFileTypes: true }); } catch { continue; }
      scanned += 1;
      for (const entry of entries) {
        if (entry.name.startsWith('.') || (entry.isDirectory() && OMIT_DIRS.has(entry.name))) continue;
        if (skipInSearch(hostRoot, directory.relative, entry.name) || (home && !directory.relative && entry.name === 'home')) continue;
        const relative = path.posix.join(directory.relative, entry.name);
        if (entry.isDirectory()) {
          if (entry.name.toLocaleLowerCase().includes(query)) results.push({ name: entry.name, path: relative, kind: 'folder' });
          queue.push({ absolute: path.join(directory.absolute, entry.name), relative });
        } else if (entry.isFile() && classify(entry.name, false) && entry.name.toLocaleLowerCase().includes(query)) {
          results.push({ name: entry.name, path: relative, kind: classify(entry.name, false) });
        }
        if (results.length >= 120) break;
      }
    }
    results.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
    return NextResponse.json({ results, scanned, partial: queue.length > 0 });
  } catch {
    return NextResponse.json({ error: 'Search could not finish.' }, { status: 500 });
  }
});
