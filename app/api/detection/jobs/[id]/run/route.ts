import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { enqueueDetectionJob } from "@/lib/queue";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: { legend_id?: unknown; legend_ids?: unknown } = {};
  try { body = await request.json(); } catch { body = {}; }
  const { resolveJobLegendIds, effectiveJobLegendIds } = await import('@/lib/job-legends');
  const job = await db.query("SELECT * FROM detection_jobs WHERE id=$1", [id]);
  if (job.rows.length === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const hasLegendInput = body.legend_ids !== undefined || body.legend_id !== undefined;
  const resolved = hasLegendInput
    ? await resolveJobLegendIds(body)
    : { legendIds: effectiveJobLegendIds(job.rows[0]), primaryLegendId: job.rows[0].legend_id ?? null };
  if ('error' in resolved) {
    return NextResponse.json({ error: resolved.error }, { status: 400 });
  }
  const { legendIds, primaryLegendId } = resolved;
  if (legendIds.length === 0) {
    return NextResponse.json(
      { error: 'Pilih minimal 1 Legend aktif terlebih dahulu sebelum menjalankan deteksi.' },
      { status: 400 },
    );
  }
  await db.query("UPDATE detection_jobs SET legend_id=$1, legend_ids=$2 WHERE id=$3", [
    primaryLegendId,
    legendIds.length > 0 ? legendIds : null,
    id,
  ]);

  await enqueueDetectionJob(id, primaryLegendId, legendIds);
  return NextResponse.json({ id, status: "QUEUED" });
}
