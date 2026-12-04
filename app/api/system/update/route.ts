import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { getCurrentUser, isSuperAdmin } from '@/lib/auth';
import { getQueueStatus } from '@/lib/queue';
import { clearVersionCache } from '@/lib/system-update';

const execFileAsync = promisify(execFile);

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

    // Use PowerShell Start-Process via -EncodedCommand (without Node detached flag,
    // which prevents Start-Process from launching cleanly in headless Windows sessions).
    // Start-Process creates an independent console process outside Node's process tree
    // and avoids the `cmd /c start` quoting bug ("The system cannot find the file Auto.").
    const psSingle = (s: string) => `'${s.replace(/'/g, "''")}'`;
    const psScript = [
      `Start-Process -FilePath ${psSingle(updaterBat)}`,
      `-WorkingDirectory ${psSingle(cwd)}`,
      `-ArgumentList @(${psSingle(String(process.pid))}, ${psSingle(appPort)}, ${psSingle(appMode)})`,
    ].join(' ');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        cwd,
        windowsHide: true,
        timeout: 8000,
      },
    );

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
