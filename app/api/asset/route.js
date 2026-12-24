import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { route } from '../../../lib/auth';
import { IMAGE_TYPES, resolveInside, sandboxHeaders } from '../../../lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('files', async (request) => {
  try {
    const relative = new URL(request.url).searchParams.get('path') || '';
    const { target } = await resolveInside(relative);
    const extension = path.extname(target).toLowerCase();
    const type = IMAGE_TYPES.get(extension);
    if (!type) return new NextResponse('Unsupported image type.', { status: 415 });
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 12 * 1024 * 1024) return new NextResponse('Image is unavailable or too large.', { status: 413 });
    return new NextResponse(await fs.readFile(target), { headers: { 'content-type': type, 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff', ...sandboxHeaders(extension) } });
  } catch (error) {
    return new NextResponse('Image not found.', { status: error.status || 404 });
  }
});
