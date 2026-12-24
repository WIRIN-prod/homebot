import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { route } from '../../../lib/auth';
import { classify, resolveInside } from '../../../lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_BYTES = 2 * 1024 * 1024;

export const GET = route('files', async (request) => {
  try {
    const relative = new URL(request.url).searchParams.get('path') || '';
    const { target } = await resolveInside(relative);
    if (!['markdown', 'code'].includes(classify(path.basename(target), false))) {
      return NextResponse.json({ error: 'That file type is not supported in the reader.' }, { status: 415 });
    }
    const stat = await fs.stat(target);
    if (!stat.isFile()) return NextResponse.json({ error: 'That path is not a file.' }, { status: 400 });
    if (stat.size > MAX_BYTES) return NextResponse.json({ error: 'This file is larger than the 2 MB preview limit.' }, { status: 413 });
    const buffer = await fs.readFile(target);
    if (buffer.includes(0)) return NextResponse.json({ error: 'This looks like a binary file.' }, { status: 415 });
    return NextResponse.json({ path: relative, name: path.basename(target), kind: classify(path.basename(target), false), size: stat.size, modified: stat.mtime.toISOString(), content: buffer.toString('utf8') });
  } catch (error) {
    const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
    return NextResponse.json({ error: status === 500 ? 'Could not read this file.' : error.message }, { status });
  }
});
