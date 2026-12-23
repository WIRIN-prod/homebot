import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { requestIsAuthorized } from '../../../lib/auth';
import { resolveInside } from '../../../lib/files';
import { pagePolicy, selfContained } from '../../../lib/page';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!requestIsAuthorized(request)) return new NextResponse('Sign in required.', { status: 401 });
  // only inside Homebot's own frame: as a page of its own it could leave for another address
  if (request.headers.get('sec-fetch-dest') === 'document') return new NextResponse('Open this page inside Homebot.', { status: 403 });
  try {
    const params = new URL(request.url).searchParams;
    const { target } = await resolveInside(params.get('path') || '');
    if (!['.html', '.htm'].includes(path.extname(target).toLowerCase())) return new NextResponse('That is not a web page.', { status: 415 });
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return new NextResponse('This page is too large to show. Download it instead.', { status: 413 });
    const html = await selfContained(await fs.readFile(target, 'utf8'), path.dirname(target));
    return new NextResponse(html, { headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer', 'content-security-policy': pagePolicy(params.get('online') === '1'),
    } });
  } catch (error) {
    return new NextResponse(error.status === 403 ? error.message : 'File not found.', { status: error.status || 404 });
  }
}
