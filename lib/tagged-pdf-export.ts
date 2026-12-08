import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  pushGraphicsState,
  popGraphicsState,
  rectangle,
  setStrokingColor,
  setLineWidth,
  stroke,
  rgb,
  degrees,
} from 'pdf-lib';
import { getAssetTypeColor } from '@/lib/asset-type-colors';

export interface TaggedPdfAssetItem {
  tag: string;
  assetType: string;
  pidPage: number | null;
  bboxX: number | null;
  bboxY: number | null;
  bboxW: number | null;
  bboxH: number | null;
}

function hexToRgbUnit(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16) / 255;
    const g = parseInt(clean[1] + clean[1], 16) / 255;
    const b = parseInt(clean[2] + clean[2], 16) / 255;
    return [r, g, b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return [r, g, b];
  }
  return [0.2, 0.32, 0.82];
}

/**
 * Map normalized visual coordinates (0..1000, top-left origin) into unrotated
 * PDF page coordinates inside CropBox so DWARFTools (`annot.rect * rot_mat`)
 * and PDF viewers align accurately at any page rotation (0/90/180/270).
 */
function mapNormalizedBoxToRawPdfRect(
  bboxX: number,
  bboxY: number,
  bboxW: number,
  bboxH: number,
  cropBox: { x: number; y: number; width: number; height: number },
  rotAngle: number
): [number, number, number, number] {
  const u0 = Math.max(0, Math.min(1, bboxX / 1000));
  const v0 = Math.max(0, Math.min(1, bboxY / 1000));
  const u1 = Math.max(0, Math.min(1, (bboxX + Math.max(bboxW, 8)) / 1000));
  const v1 = Math.max(0, Math.min(1, (bboxY + Math.max(bboxH, 8)) / 1000));

  const mapPt = (u: number, v: number): [number, number] => {
    const rot = ((rotAngle % 360) + 360) % 360;
    if (rot === 90) {
      return [cropBox.x + v * cropBox.width, cropBox.y + u * cropBox.height];
    }
    if (rot === 180) {
      return [cropBox.x + (1 - u) * cropBox.width, cropBox.y + v * cropBox.height];
    }
    if (rot === 270) {
      return [cropBox.x + (1 - v) * cropBox.width, cropBox.y + (1 - u) * cropBox.height];
    }
    return [cropBox.x + u * cropBox.width, cropBox.y + (1 - v) * cropBox.height];
  };

  const [xA, yA] = mapPt(u0, v0);
  const [xB, yB] = mapPt(u1, v1);
  return [Math.min(xA, xB), Math.min(yA, yB), Math.max(xA, xB), Math.max(yA, yB)];
}

function escapePdfText(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, ' ');
}

/**
 * Generates a Tagged PDF with native `/Subtype /FreeText` PDF annotations
 * + explicit `/AP` Appearance Streams for every asset so it:
 * 1) Renders sharp colored boxes + readable tag pills in Chrome/Acrobat/Bluebeam, AND
 * 2) Extracts directly via DWARFTools (`extract_freetext_annotations` mode="auto")
 *    with exact center coordinates.
 */
export async function buildTaggedPdfBuffer(
  sourcePdfBuffer: Buffer,
  items: TaggedPdfAssetItem[]
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(sourcePdfBuffer as unknown as Uint8Array, {
    ignoreEncryption: true,
  });
  const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const pages = pdfDoc.getPages();

  for (const item of items) {
    if (
      item.bboxX == null ||
      item.bboxY == null ||
      item.bboxW == null ||
      item.bboxH == null
    ) {
      continue;
    }

    const pageIdx = Math.max(0, Math.min(pages.length - 1, (item.pidPage ?? 1) - 1));
    const page = pages[pageIdx];
    const cropBox = page.getCropBox() || page.getMediaBox();
    const rotAngle = page.getRotation()?.angle ?? 0;

    const [x0, y0, x1, y1] = mapNormalizedBoxToRawPdfRect(
      item.bboxX,
      item.bboxY,
      item.bboxW,
      item.bboxH,
      cropBox,
      rotAngle
    );
    const rectW = Math.max(x1 - x0, 6);
    const rectH = Math.max(y1 - y0, 6);

    const { stroke: strokeHex } = getAssetTypeColor(item.assetType);
    const [r, g, b] = hexToRgbUnit(strokeHex);
    const strokeClr = rgb(r, g, b);

    // Strip any newlines / ignore phrases so DWARFTools reads clean primary tag
    const cleanTag = escapePdfText(item.tag.replace(/\s+/g, ' ').trim());
    if (!cleanTag) continue;

    // Adaptive font size proportional to visual page width (~6.5pt on A1 2384pt, ~4.5pt on A3)
    const visW = ((rotAngle % 180) + 180) % 180 === 90 ? cropBox.height : cropBox.width;
    const fontSize = Math.max(4.5, Math.min(8.5, visW * 0.0028));
    const textW = font.widthOfTextAtSize(cleanTag, fontSize);
    const padX = 2.5;
    const padY = 1.5;
    const pillW = textW + padX * 2;
    const pillH = fontSize + padY * 2;

    // Build Form XObject Appearance Stream (/AP /N) relative to [0, 0, rectW, rectH]
    // Draws crisp colored border around the symbol at exact /Rect (keeps DWARFTools center exact)
    const fontKey = 'F1';
    const operators = [
      pushGraphicsState(),
      setLineWidth(Math.max(0.8, Math.min(1.6, visW * 0.0006))),
      setStrokingColor(strokeClr),
      rectangle(0.5, 0.5, Math.max(1, rectW - 1), Math.max(1, rectH - 1)),
      stroke(),
      popGraphicsState(),
    ];

    const apStream = pdfDoc.context.formXObject(operators, {
      BBox: pdfDoc.context.obj([0, 0, rectW, rectH]),
      Resources: pdfDoc.context.obj({
        Font: { [fontKey]: font.ref },
      }),
    });
    const apStreamRef = pdfDoc.context.register(apStream);

    const annotDict = pdfDoc.context.obj({
      Type: 'Annot',
      Subtype: 'FreeText',
      Rect: [x0, y0, x1, y1],
      Contents: PDFString.of(cleanTag),
      Subj: PDFString.of(escapePdfText(item.assetType || 'Asset')),
      T: PDFString.of('TagFlow'),
      F: 4, // Print flag
      C: [r, g, b],
      BS: { W: 1, S: 'S' },
      DA: PDFString.of(`/${fontKey} ${fontSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`),
      AP: { N: apStreamRef },
    });
    const annotRef = pdfDoc.context.register(annotDict);

    // Subtle semi-transparent symbol highlight on page canvas
    page.drawRectangle({
      x: x0,
      y: y0,
      width: rectW,
      height: rectH,
      color: strokeClr,
      opacity: 0.08,
      borderWidth: 0,
      rotate: degrees(0),
    });

    // Unclipped readable tag pill placed right above (or below if near top edge) the symbol box
    const pillX = Math.min(x0, cropBox.x + cropBox.width - pillW - 1);
    const fitsAbove = y1 + 1 + pillH <= cropBox.y + cropBox.height;
    const pillY = fitsAbove ? y1 + 1 : Math.max(cropBox.y + 1, y0 - pillH - 1);

    page.drawRectangle({
      x: Math.max(cropBox.x + 1, pillX),
      y: pillY,
      width: pillW,
      height: pillH,
      color: rgb(1, 1, 1),
      opacity: 0.92,
      borderColor: strokeClr,
      borderWidth: 0.7,
    });
    page.drawText(cleanTag, {
      x: Math.max(cropBox.x + 1, pillX) + padX,
      y: pillY + padY + 0.5,
      size: fontSize,
      font,
      color: strokeClr,
    });

    let annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) {
      annots = pdfDoc.context.obj([]) as PDFArray;
      page.node.set(PDFName.of('Annots'), annots);
    }
    annots.push(annotRef);
  }

  return pdfDoc.save();
}
