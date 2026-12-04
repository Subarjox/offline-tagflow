import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getCurrentUser, isSuperAdmin } from '@/lib/auth';
import { getQueueStatus } from '@/lib/queue';
import { clearVersionCache } from '@/lib/system-update';

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    if (!isSuperAdmin(user)) {
      return NextResponse.json(
        { error: 'Hanya Super Admin yang diizinkan menjalankan update aplikasi.' },
        { status: 403 },
      );
    }

    const qStatus = getQueueStatus();
    if (qStatus.pending + qStatus.size > 0) {
      return NextResponse.json(
        { error: 'Sedang ada pekerjaan deteksi P&ID yang berjalan. Tunggu selesai atau batalkan deteksi sebelum update.' },
        { status: 409 },
      );
    }

    if (process.platform !== 'win32') {
      return NextResponse.json(
        { error: 'Auto-update otomatis lewat skrip Windows saat ini hanya tersedia di Windows.' },
        { status: 400 },
      );
    }

    const cwd = process.cwd();
    const updaterBat = path.resolve(cwd, 'scripts', 'self-update.bat');
    if (!fs.existsSync(updaterBat)) {
      return NextResponse.json(
        { error: 'Skrip scripts/self-update.bat tidak ditemukan.' },
        { status: 500 },
      );
    }

    const appPort = process.env.PORT || '3000';
    const appMode = process.env.NODE_ENV === 'production' ? 'start' : 'dev';
    clearVersionCache();

    // Launch completely detached updater terminal so it survives stopping Next.js
    const child = spawn(
      'cmd.exe',
      ['/c', 'start', '"Offline-Tagflow Auto Updater"', 'cmd.exe', '/c', updaterBat, String(process.pid), appPort, appMode],
      {
        cwd,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      },
    );
    child.unref();

    return NextResponse.json(
      {
        ok: true,
        updating: true,
        message: 'Server akan dimatikan sebentar untuk mengunduh pembaruan dari GitHub dan otomatis menyala kembali.',
      },
      { status: 202 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[system/update POST]', msg);
    return NextResponse.json({ error: msg || 'Gagal memulai proses update' }, { status: 500 });
  }
}
