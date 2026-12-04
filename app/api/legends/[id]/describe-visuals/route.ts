import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { getFile } from '@/lib/storage';
import { describeLegendSymbolCrops, type CropDescribeInput } from '@/lib/legend-extract';
import { buildComputedFeaturesWithFingerprint } from '@/lib/legend-visual-fingerprint';

export const maxDuration = 300;

interface SymbolRow {
  id: string;
  asset_type: string;
  symbol_name: string | null;
  reference_image_url: string | null;
  computed_features: Record<string, unknown> | null;
}

async function runDescribeForLegend(
  legendId: string,
  onlyMissing: boolean,
  onProgress?: (info: { current: number; total: number; message: string; pct: number }) => Promise<void> | void,
) {
  const res = await db.query<SymbolRow>(
    `SELECT id, asset_type, symbol_name, reference_image_url, computed_features
     FROM legend_symbols
     WHERE legend_id = $1 AND status != 'REJECTED' AND reference_image_url IS NOT NULL
     ORDER BY asset_type ASC, symbol_name ASC`,
    [legendId],
  );

  const targets = onlyMissing
    ? res.rows.filter((r) => !(r.computed_features && (r.computed_features as Record<string, unknown>).visual_fingerprint))
    : res.rows;

  const inputs: CropDescribeInput[] = [];
  for (const row of targets) {
    if (!row.reference_image_url) continue;
    try {
      const pngBuffer = (await getFile(row.reference_image_url)) as unknown as Buffer;
      inputs.push({
        id: row.id,
        symbol_name: row.symbol_name,
        asset_type: row.asset_type,
        pngBuffer,
      });
    } catch {
      // Skip unreadable crop file
    }
  }

  if (inputs.length === 0) {
    return { updated: 0, total: res.rows.length, skipped: res.rows.length };
  }

  const fpMap = await describeLegendSymbolCrops(inputs, onProgress);

  let updated = 0;
  for (const row of targets) {
    const fp = fpMap.get(row.id);
    if (!fp) continue;
    const merged = buildComputedFeaturesWithFingerprint(row.computed_features, fp);
    await db.query(
      'UPDATE legend_symbols SET computed_features = $1, updated_at = NOW() WHERE id = $2 AND legend_id = $3',
      [JSON.stringify(merged), row.id, legendId],
    );
    updated++;
  }

  return { updated, total: targets.length, skipped: targets.length - updated };
}

/**
 * POST /api/legends/[id]/describe-visuals
 * Runs AGY visual inspection across the legend's stored symbol crops in batches
 * and persists `computed_features.visual_fingerprint` without wiping manual edits/re-crops.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const legCheck = await db.query('SELECT id, is_builtin FROM legends WHERE id=$1', [id]);
    if (legCheck.rows.length === 0) {
      return NextResponse.json({ error: 'Legend not found' }, { status: 404 });
    }
    if (legCheck.rows[0]?.is_builtin) {
      return NextResponse.json({ error: 'Built-in legends cannot be modified.' }, { status: 403 });
    }

    const { getAgyUsage } = await import('@/lib/antigravity-headless-client');
    const agyUsage = await getAgyUsage(true);
    if (agyUsage.available && agyUsage.isFullScanBlocked) {
      return NextResponse.json(
        {
          error: agyUsage.fullScanBlockedMessage || 'Kuota Antigravity CLI <= 5%. Tunggu reset sebelum menganalisis visual legend.',
          quotaExceeded: true,
          usage: agyUsage,
        },
        { status: 429 },
      );
    }

    const onlyMissing = req.nextUrl.searchParams.get('only_missing') === 'true';
    const isStream =
      req.nextUrl.searchParams.get('stream') === 'true' ||
      req.headers.get('accept')?.includes('text/event-stream');

    if (isStream) {
      const encoder = new TextEncoder();
      const stream = new TransformStream();
      const writer = stream.writable.getWriter();
      const send = async (data: Record<string, unknown>) => {
        try {
          await writer.write(encoder.encode(JSON.stringify(data) + '\n'));
        } catch {}
      };

      (async () => {
        try {
          await send({ stage: 'start', pct: 5, message: 'Memuat crop simbol legend...' });
          const summary = await runDescribeForLegend(id, onlyMissing, async (info) => {
            await send({ stage: 'describe', ...info });
          });
          await send({
            stage: 'done',
            pct: 100,
            message: `Selesai! ${summary.updated} simbol dideskripsikan ke computed_features.`,
            result: summary,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error('[legend/describe-visuals] stream error:', msg);
          await send({ stage: 'error', error: msg });
        } finally {
          try {
            await writer.close();
          } catch {}
        }
      })();

      return new Response(stream.readable, {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    }

    const summary = await runDescribeForLegend(id, onlyMissing);
    return NextResponse.json(summary);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[legend/describe-visuals] error:', msg);
    return NextResponse.json({ error: 'Describe visuals failed', detail: msg.slice(0, 400) }, { status: 500 });
  }
}
