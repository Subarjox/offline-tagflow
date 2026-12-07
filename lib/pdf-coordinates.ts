import { PDFDocument } from 'pdf-lib';
import db from '@/lib/db';
import { getFile } from '@/lib/storage';

export interface PdfPageSize {
  width: number;
  height: number;
}

export interface NormalizedBbox {
  bbox_x: number | null | undefined;
  bbox_y: number | null | undefined;
  bbox_w: number | null | undefined;
  bbox_h: number | null | undefined;
  pid_page?: number | null | undefined;
}

/**
 * Resolve original 1x PDF page dimensions (in PDF px / 72-DPI points, accounting
 * for page rotation so axes match the rendered viewer canvas).
 * Returns an empty map for non-PDF documents (e.g. DXF).
 */
export async function getDocumentPdfPageSizes(documentId: string): Promise<{
  isPdf: boolean;
  pageSizes: Map<number, PdfPageSize>;
}> {
  const pageSizes = new Map<number, PdfPageSize>();

  const docRes = await db.query<{ file_type: string | null; file_path: string | null }>(
    'SELECT file_type, file_path FROM documents WHERE id = $1',
    [documentId]
  );
  if (docRes.rows.length === 0) {
    return { isPdf: false, pageSizes };
  }

  const doc = docRes.rows[0];
  if (doc.file_type !== 'pdf') {
    return { isPdf: false, pageSizes };
  }

  // Prefer exact 1x size from the stored PDF (including /Rotate orientation)
  if (doc.file_path) {
    try {
      const buf = (await getFile(doc.file_path)) as unknown as Buffer;
      const pdfDoc = await PDFDocument.load(buf as unknown as Uint8Array, { ignoreEncryption: true });
      const total = pdfDoc.getPageCount();
      for (let i = 0; i < total; i++) {
        const pg = pdfDoc.getPage(i);
        const sz = pg.getSize();
        const rot = ((pg.getRotation()?.angle ?? 0) % 360 + 360) % 360;
        const quarterTurn = rot === 90 || rot === 270;
        pageSizes.set(i + 1, {
          width: quarterTurn ? sz.height : sz.width,
          height: quarterTurn ? sz.width : sz.height,
        });
      }
      if (pageSizes.size > 0) {
        return { isPdf: true, pageSizes };
      }
    } catch {
      // Fall back to document_pages metadata below
    }
  }

  // Fallback: document_pages stores rendered 4x dimensions
  const pagesRes = await db.query<{ page_number: number; width: number | null; height: number | null }>(
    'SELECT page_number, width, height FROM document_pages WHERE document_id = $1',
    [documentId]
  );
  for (const row of pagesRes.rows) {
    if (row.width && row.height && row.width > 0 && row.height > 0) {
      pageSizes.set(row.page_number, {
        width: row.width / 4,
        height: row.height / 4,
      });
    }
  }

  return { isPdf: true, pageSizes };
}

/**
 * Convert normalized 0-1000 bbox into original 1x PDF pixel coordinates:
 * "X: <x>, Y: <y>, W: <w>, H: <h> px"
 */
export function formatPdfBboxPx(
  bbox: NormalizedBbox,
  pageSizes: Map<number, PdfPageSize>,
  isPdf: boolean
): string | null {
  if (!isPdf) return null;
  if (
    bbox.bbox_x == null ||
    bbox.bbox_y == null ||
    bbox.bbox_w == null ||
    bbox.bbox_h == null
  ) {
    return null;
  }

  const pageNum = bbox.pid_page && bbox.pid_page > 0 ? bbox.pid_page : 1;
  const size = pageSizes.get(pageNum) ?? pageSizes.get(1);
  if (!size || size.width <= 0 || size.height <= 0) {
    return null;
  }

  const x = Math.round((bbox.bbox_x / 1000) * size.width);
  const y = Math.round((bbox.bbox_y / 1000) * size.height);
  const w = Math.round((bbox.bbox_w / 1000) * size.width);
  const h = Math.round((bbox.bbox_h / 1000) * size.height);

  return `X: ${x}, Y: ${y}, W: ${w}, H: ${h} px`;
}
