import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { route } from '../../../lib/auth';
import { IMAGE_TYPES, resolveInside, sandboxHeaders } from '../../../lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const types = new Map([
  ...IMAGE_TYPES,
  ['.pdf', 'application/pdf'], ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'], ['.ogv', 'video/ogg'], ['.mp3', 'audio/mpeg'], ['.m4a', 'audio/mp4'],
  ['.wav', 'audio/wav'], ['.ogg', 'audio/ogg'], ['.oga', 'audio/ogg'], ['.flac', 'audio/flac'],
  ['.aac', 'audio/aac'], ['.opus', 'audio/ogg'], ['.html', 'text/html; charset=utf-8'], ['.htm', 'text/html; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'], ['.tsv', 'text/tab-separated-values; charset=utf-8'],
]);
const inlineExtensions = new Set(types.keys());

export const GET = route('files', async (request) => {
  try {
    const relative = new URL(request.url).searchParams.get('path') || '';
    const { target } = await resolveInside(relative);
    const stat = await fs.stat(target);
    if (!stat.isFile()) return new NextResponse('That path is not a file.', { status: 400 });
    if (stat.size === 0) return new NextResponse(new Uint8Array(), { headers: { 'content-length': '0', 'cache-control': 'private, no-store' } });
    const extension = path.extname(target).toLowerCase();
    const contentType = types.get(extension) || 'application/octet-stream';
    const range = request.headers.get('range');
    let start = 0, end = stat.size - 1, status = 200;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return new NextResponse(null, { status: 416, headers: { 'content-range': `bytes */${stat.size}` } });
      if (!match[1]) { const suffix = Number(match[2]); start = Math.max(0, stat.size - suffix); }
      else start = Number(match[1]);
      if (match[1] && match[2]) end = Math.min(stat.size - 1, Number(match[2]));
      if (start > end || start >= stat.size) return new NextResponse(null, { status: 416, headers: { 'content-range': `bytes */${stat.size}` } });
      status = 206;
    }
    const headers = {
      'content-type': contentType,
      'content-length': String(end - start + 1),
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    };
    if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
    const download = new URL(request.url).searchParams.has('download');
    if (download || !inlineExtensions.has(extension)) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(target))}`;
    Object.assign(headers, sandboxHeaders(extension));
    const stream = createReadStream(target, { start, end });
    return new NextResponse(Readable.toWeb(stream), { status, headers });
  } catch (error) {
    return new NextResponse(error.status === 403 ? error.message : 'File not found.', { status: error.status || (error.code === 'ENOENT' ? 404 : 500) });
  }
});
