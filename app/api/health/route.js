import { NextResponse } from 'next/server';
import { route } from '../../../lib/auth';

export const GET = route('public', () => NextResponse.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } }));
