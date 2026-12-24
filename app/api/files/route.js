import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { route } from '../../../lib/auth';
import { classify, OMIT_DIRS, resolveInside } from '../../../lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('files', async (request) => {
  try {
    const params = new URL(request.url).searchParams;
    const relative = params.get('path') || '';
    const includeHidden = params.get('hidden') === 'true';
    const { target } = await resolveInside(relative);
    const directory = await fs.stat(target);
    if (!directory.isDirectory()) return NextResponse.json({ error: 'That path is not a folder.' }, { status: 400 });
    const children = await fs.readdir(target, { withFileTypes: true });
    const entries = [];
    for (const child of children) {
      if (!includeHidden && child.name.startsWith('.')) continue;
      if (child.isDirectory() && OMIT_DIRS.has(child.name)) continue;
      if (!child.isDirectory() && !child.isFile()) continue;
      const kind = classify(child.name, child.isDirectory());
      if (!kind) continue;
      // a folder that cannot be read still gets listed, just without its date
      const stat = await fs.stat(path.join(target, child.name)).catch((e) => { if (child.isDirectory()) return null; throw e; });
      const size = child.isDirectory() ? null : stat.size;
      const modified = stat?.mtime.toISOString() ?? null;
      entries.push({ name: child.name, path: path.posix.join(relative, child.name), kind, size, modified });
    }
    entries.sort((a, b) => {
      if (a.kind === 'folder' && b.kind !== 'folder') return -1;
      if (b.kind === 'folder' && a.kind !== 'folder') return 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    return NextResponse.json({ path: relative, entries });
  } catch (error) {
    const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
    return NextResponse.json({ error: status === 500 ? 'Could not read this folder.' : error.message }, { status });
  }
});
