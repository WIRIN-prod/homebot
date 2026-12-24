// The Android app built by android/build.sh. It holds this server's addresses, so only signed-in people get it.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { route } from '../../../lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const dir = process.env.APK_DIR || '/apk';

export const GET = route('account', async (request) => {
  const apk = path.join(dir, 'homebot.apk');
  const version = await fs.readFile(path.join(dir, 'homebot.version'), 'utf8').then((v) => v.trim(), () => null);
  const size = await fs.stat(apk).then((s) => s.size, () => 0);
  const headers = { 'cache-control': 'private, no-store' };
  if (!new URL(request.url).searchParams.has('file')) return NextResponse.json({ version: size ? version : null }, { headers });
  if (!size) return new NextResponse('No app has been built on this server.', { status: 404 });
  return new NextResponse(Readable.toWeb(createReadStream(apk)), { headers: { ...headers,
    'content-type': 'application/vnd.android.package-archive', 'content-length': String(size),
    'content-disposition': 'attachment; filename="homebot.apk"', 'x-content-type-options': 'nosniff' } });
});
