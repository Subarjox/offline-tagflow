import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { getFile } from '@/lib/storage';
import { buildTaggedPdfBuffer, TaggedPdfAssetItem } from '@/lib/tagged-pdf-export';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;

    const docRes = await db.query<{
      id: string;
      filename: string;
      file_path: string;
      file_type: string | null;
    }>('SELECT id, filename, file_path, file_type FROM documents WHERE id = $1', [id]);

    if (docRes.rows.length === 0) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 });
    }
    const doc = docRes.rows[0];
    if (doc.file_type !== 'pdf') {
      return NextResponse.json(
        { error: 'Export Tagged PDF hanya tersedia untuk dokumen PDF' },
        { status: 400 }
      );
    }

    let rows = (
      await db.query<{
        tag_no_proposed: string | null;
        asset_tag: string | null;
        asset_type: string;
        pid_page: number | null;
        bbox_x: number | null;
        bbox_y: number | null;
        bbox_w: number | null;
        bbox_h: number | null;
      }>(
        `SELECT m.tag_no_proposed, d.asset_tag, d.asset_type, d.pid_page,
                d.bbox_x, d.bbox_y, d.bbox_w, d.bbox_h
         FROM detection_mdo_records m
         JOIN detections d ON d.id = m.detection_id
         WHERE m.document_id = $1
           AND (d.review_status = 'APPROVED' OR d.detection_status IN ('CONFIRMED', 'MANUAL'))
           AND d.detection_status != 'REJECTED'
           AND d.review_status != 'REJECTED'
           AND m.approval_status = 'APPROVED'
         ORDER BY m.created_at, m.id`,
        [id]
      )
    ).rows;

    if (rows.length === 0) {
      rows = (
        await db.query<{
          tag_no_proposed: string | null;
          asset_tag: string | null;
          asset_type: string;
          pid_page: number | null;
          bbox_x: number | null;
          bbox_y: number | null;
          bbox_w: number | null;
          bbox_h: number | null;
        }>(
          `SELECT m.tag_no_proposed, d.asset_tag, d.asset_type, d.pid_page,
                  d.bbox_x, d.bbox_y, d.bbox_w, d.bbox_h
           FROM detection_mdo_records m
           JOIN detections d ON d.id = m.detection_id
           WHERE m.document_id = $1
             AND (d.review_status = 'APPROVED' OR d.detection_status IN ('CONFIRMED', 'MANUAL'))
             AND d.detection_status != 'REJECTED'
             AND d.review_status != 'REJECTED'
             AND m.approval_status != 'REJECTED'
           ORDER BY m.created_at, m.id`,
          [id]
        )
      ).rows;
    }

    if (rows.length === 0) {
      return NextResponse.json(
        { error: 'Belum ada aset MDO yang dapat di-export ke PDF.' },
        { status: 400 }
      );
    }

    // Gate: every active MDO asset must be tagged before exporting Tagged PDF
    const untaggedCount = rows.filter((r) => !(r.tag_no_proposed || r.asset_tag || '').trim()).length;
    if (untaggedCount > 0) {
      return NextResponse.json(
        {
          error: `Masih ada ${untaggedCount} aset yang belum memiliki tag. Jalankan "Auto-Tag Aset Kosong" terlebih dahulu.`,
          untaggedCount,
        },
        { status: 400 }
      );
    }

    const items: TaggedPdfAssetItem[] = rows.map((r) => ({
      tag: (r.tag_no_proposed || r.asset_tag || '').trim(),
      assetType: r.asset_type,
      pidPage: r.pid_page,
      bboxX: r.bbox_x,
      bboxY: r.bbox_y,
      bboxW: r.bbox_w,
      bboxH: r.bbox_h,
    }));

    const sourceBuf = (await getFile(doc.file_path)) as unknown as Buffer;
    const outBytes = await buildTaggedPdfBuffer(sourceBuf, items);

    const outName = `Tagged-${doc.filename.replace(/\.pdf$/i, '')}.pdf`;
    return new NextResponse(Buffer.from(outBytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${outName}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[mdo/export-pdf GET]', msg);
    return NextResponse.json({ error: `Export Tagged PDF gagal: ${msg}` }, { status: 500 });
  }
}
