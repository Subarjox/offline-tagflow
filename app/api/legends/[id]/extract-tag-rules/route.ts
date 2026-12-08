import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { checkActiveProviderReadyForJob } from '@/lib/ai-providers';
import {
  extractCorporateTagRulesForLegend,
  LegendSymbolInputRef,
} from '@/lib/corporate-tag-rules';

export const maxDuration = 300;
const MAX_RULE_PDF_BYTES = 50 * 1024 * 1024;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: legendId } = await params;

    const legendRes = await db.query<{ id: string; name: string; is_builtin: boolean }>(
      'SELECT id, name, is_builtin FROM legends WHERE id = $1',
      [legendId]
    );
    if (legendRes.rows.length === 0) {
      return NextResponse.json({ error: 'Legend not found' }, { status: 404 });
    }
    const legend = legendRes.rows[0];
    if (legend.is_builtin) {
      return NextResponse.json(
        { error: 'Built-in standard legends cannot be modified.' },
        { status: 403 }
      );
    }

    const ready = await checkActiveProviderReadyForJob({ actionLabel: 'ekstrak prosedur penamaan tag' });
    if (!ready.ok) {
      return NextResponse.json(ready.body, { status: ready.status });
    }

    const formData = await request.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'File PDF prosedur penamaan wajib diupload' }, { status: 400 });
    }
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      return NextResponse.json({ error: 'Hanya file PDF yang didukung' }, { status: 400 });
    }
    if (file.size === 0 || file.size > MAX_RULE_PDF_BYTES) {
      return NextResponse.json(
        { error: 'Ukuran file PDF tidak valid (maks. 50 MB)' },
        { status: 400 }
      );
    }

    const symRes = await db.query<LegendSymbolInputRef>(
      `SELECT id, asset_type, symbol_name, tag_pattern
       FROM legend_symbols
       WHERE legend_id = $1 AND status != 'REJECTED'
       ORDER BY created_at ASC`,
      [legendId]
    );
    if (symRes.rows.length === 0) {
      return NextResponse.json(
        { error: 'Legend belum memiliki simbol untuk dipetakan' },
        { status: 400 }
      );
    }

    const pdfBuffer = Buffer.from(await file.arrayBuffer());
    const result = await extractCorporateTagRulesForLegend({
      pdfBuffer,
      filename: file.name,
      legendName: legend.name,
      symbols: symRes.rows,
    });

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[legends/extract-tag-rules POST]', msg);
    return NextResponse.json(
      { error: `Gagal mengekstrak aturan penamaan: ${msg}` },
      { status: 500 }
    );
  }
}
