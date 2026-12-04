import { NextRequest, NextResponse } from "next/server";
import { v4 as uuidv4 } from "uuid";
import db from "@/lib/db";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { getTuning } from "@/lib/tuning";
import { getCurrentUser } from "@/lib/auth";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;

  const documentId = params.get("document_id");
  const projectId = params.get("project_id");
  const status = params.get("status");
  const page = Math.max(1, parseInt(params.get("page") ?? "1", 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(params.get("limit") ?? "20", 10) || 20));
  const offset = (page - 1) * limit;

  const conds: string[] = [];
  const vals: unknown[] = [];
  let i = 1;

  if (documentId) { conds.push(`j.document_id = $${i++}`); vals.push(documentId); }
  if (projectId)  { conds.push(`j.project_id = $${i++}`);  vals.push(projectId); }
  if (status)     { conds.push(`j.status = $${i++}`);       vals.push(status); }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

  // Total count query
  const countResult = await db.query(
    `SELECT COUNT(*) AS total FROM detection_jobs j ${where}`,
    vals
  );
  const total = parseInt(countResult.rows[0].total, 10);

  // Main query: job rows + per-job detection counts via subquery
  const dataResult = await db.query(
    `SELECT
       j.*,
       COALESCE(s.total,     0)::int AS total_detections,
       COALESCE(s.confirmed, 0)::int AS confirmed_detections,
       COALESCE(s.pending,   0)::int AS pending_detections,
       COALESCE(s.rejected,  0)::int AS rejected_detections,
       COALESCE(s.detected,  0)::int AS detected_detections
     FROM detection_jobs j
     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)                                          AS total,
         COUNT(*) FILTER (WHERE d.review_status = 'APPROVED')  AS confirmed,
         COUNT(*) FILTER (WHERE d.review_status = 'PENDING')   AS pending,
         COUNT(*) FILTER (WHERE d.review_status = 'REJECTED')  AS rejected,
         COUNT(*) FILTER (WHERE d.detection_status = 'DETECTED')  AS detected
       FROM detections d
       WHERE d.job_id = j.id
     ) s ON true
     ${where}
     ORDER BY j.created_at DESC
     LIMIT $${i} OFFSET $${i + 1}`,
    [...vals, limit, offset]
  );

  const data = dataResult.rows.map((row) => {
    const {
      total_detections,
      confirmed_detections,
      pending_detections,
      rejected_detections,
      detected_detections,
      ...job
    } = row;
    return {
      ...job,
      stats: {
        total:     total_detections,
        confirmed: confirmed_detections,
        pending:   pending_detections,
        rejected:  rejected_detections,
        detected:  detected_detections,
      },
    };
  });

  return NextResponse.json({ data, total, page, limit });
}

export async function POST(request: NextRequest) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const maxTriggers = (await getTuning()).performance.rateLimitDetectionTriggers;
  const rl = checkRateLimit(`detection:${ip}`, maxTriggers, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many detection requests. Try again later.' },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  const { document_id, legend_id, legend_ids, project_id, detection_mode, custom_regions } = await request.json();
  if (!document_id) return NextResponse.json({ error: "document_id required" }, { status: 400 });

  const { enqueueDetectionJob, getQueueStatus } = await import('@/lib/queue');
  const qStatus = getQueueStatus();
  if (qStatus.pending + qStatus.size > 0) {
    return NextResponse.json(
      { error: "Sedang ada 1 pekerjaan deteksi yang berjalan. Tunggu hingga selesai sebelum menjalankan file atau scan berikutnya." },
      { status: 409 },
    );
  }

  const parsedCustomRegions = Array.isArray(custom_regions)
    ? custom_regions
        .filter(
          (r): r is { x: number; y: number; width: number; height: number; page?: number; label?: string } =>
            Boolean(r && typeof r === 'object') &&
            Number.isFinite(Number((r as Record<string, unknown>).x)) &&
            Number.isFinite(Number((r as Record<string, unknown>).y)) &&
            Number((r as Record<string, unknown>).width) >= 8 &&
            Number((r as Record<string, unknown>).height) >= 8,
        )
        .slice(0, 20)
        .map((r, idx) => ({
          x: Math.max(0, Math.min(990, Number(r.x))),
          y: Math.max(0, Math.min(990, Number(r.y))),
          width: Math.max(8, Math.min(1000 - Math.max(0, Number(r.x)), Number(r.width))),
          height: Math.max(8, Math.min(1000 - Math.max(0, Number(r.y)), Number(r.height))),
          page: Number.isFinite(Number(r.page)) ? Math.max(1, Math.round(Number(r.page))) : 1,
          label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : `screenshot #${idx + 1}`,
        }))
    : undefined;

  const isRegionScreenshotMode = Boolean(parsedCustomRegions && parsedCustomRegions.length > 0);
  const id = uuidv4();

  const { resolveJobLegendIds } = await import('@/lib/job-legends');
  const resolved = await resolveJobLegendIds({ legend_id, legend_ids });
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

  const { getAgyUsage } = await import('@/lib/antigravity-headless-client');
  const agyUsage = await getAgyUsage(true);
  if (agyUsage.available) {
    const tooManyRegionBoxes = isRegionScreenshotMode && (parsedCustomRegions?.length ?? 0) > 2;
    const blockedByQuota = isRegionScreenshotMode
      ? agyUsage.isExhausted || (tooManyRegionBoxes && agyUsage.isFullScanBlocked)
      : agyUsage.isFullScanBlocked;

    if (blockedByQuota) {
      const msg = isRegionScreenshotMode && !agyUsage.isExhausted && tooManyRegionBoxes
        ? `Kuota sisa ${agyUsage.minRemainingPct}% (<= 5%). Mode Region Screenshot dibatasi maksimal 2 kotak sekaligus agar kuota tidak habis di tengah jalan.`
        : agyUsage.fullScanBlockedMessage || agyUsage.exhaustedMessage || 'Kuota Antigravity CLI menipis/habis. Tunggu reset kuota.';
      return NextResponse.json(
        {
          error: msg,
          quotaExceeded: true,
          usage: agyUsage,
        },
        { status: 429 },
      );
    }
  }

  const user = await getCurrentUser(request);
  const validDetectionMode = (detection_mode === 'full' || detection_mode === 'flow' || detection_mode === 'both')
    ? detection_mode as 'full' | 'flow' | 'both'
    : undefined;

  // Full-page run replaces prior unreviewed DETECTED/PENDING detections.
  // Region-Screenshot mode preserves existing detections and adds/deduplicates only inside selected boxes.
  if (!isRegionScreenshotMode) {
    await db.query(
      `DELETE FROM detections
       WHERE document_id = $1
         AND review_status = 'PENDING'
         AND detection_status = 'DETECTED'`,
      [document_id]
    );
  }

  await db.query(
    "INSERT INTO detection_jobs (id, document_id, legend_id, legend_ids, project_id, status, progress_pct, user_id) VALUES ($1,$2,$3,$4,$5,'PENDING',0,$6)",
    [id, document_id, primaryLegendId, legendIds.length > 0 ? legendIds : null, project_id ?? null, user?.id ?? null],
  );
  const enqueued = await enqueueDetectionJob(id, primaryLegendId, legendIds, validDetectionMode, parsedCustomRegions);
  if (!enqueued) {
    console.warn(`[detection] Redis unavailable, job ${id} left as PENDING — worker will recover on startup`);
  }
  return NextResponse.json({ id, document_id, legend_id: primaryLegendId, legend_ids: legendIds, status: "PENDING" }, { status: 201 });
}
