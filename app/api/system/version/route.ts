import { NextRequest, NextResponse } from 'next/server';
import { getSystemVersionStatus } from '@/lib/system-update';

export async function GET(req: NextRequest) {
  try {
    const force = req.nextUrl.searchParams.get('force') === 'true';
    const status = await getSystemVersionStatus(force);
    return NextResponse.json(status);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[system/version GET]', msg);
    return NextResponse.json({ error: 'Gagal memeriksa versi aplikasi' }, { status: 500 });
  }
}
