import { PDFDocument } from "pdf-lib";
import { execFile } from "child_process";
import path from "path";
import { env } from "./env";
const RENDER_SCRIPT = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "scripts/render-page.mjs");

const ALLOWED_MIME = ["application/pdf"];
const MIN_VECTOR_STROKE_PX = 1.8;
const MAX_MIN_STROKE_PT = 0.65;
const MIN_MIN_STROKE_PT = 0.25;
const STROKE_WIDTH_REGEX = /(^|[\s\[\]<>()])((?:\d+(?:\.\d*)?|\.\d+))(\s+w)(?=$|[\s\[\]<>()/%])/g;

interface PdfObjectLike {
  isNull?: () => boolean;
  isArray?: () => boolean;
  isDictionary?: () => boolean;
  isStream?: () => boolean;
  isBoolean?: () => boolean;
  isName?: () => boolean;
  asBoolean?: () => boolean;
  asName?: () => string;
  asNumber?: () => number;
  length?: number;
  get: (...args: Array<string | number>) => PdfObjectLike | undefined;
  put: (key: string | number, value: unknown) => void;
  forEach?: (cb: (val: PdfObjectLike, key: string) => void) => void;
  resolve?: () => PdfObjectLike;
  readStream?: () => { asUint8Array: () => Uint8Array };
  writeStream?: (buf: Uint8Array | Buffer) => void;
  toString?: () => string;
}

interface PdfDocLike {
  findPage?: (pageIndex: number) => PdfObjectLike | undefined;
  newBoolean?: (val: boolean) => unknown;
}

function clampPlainSegmentWidths(segment: string, minStrokePt: number): { out: string; clamped: number } {
  let clamped = 0;
  const out = segment.replace(STROKE_WIDTH_REGEX, (match, pre, num, op) => {
    const val = parseFloat(num);
    if (Number.isFinite(val) && val >= 0 && val < minStrokePt) {
      clamped++;
      return `${pre}${minStrokePt}${op}`;
    }
    return match;
  });
  return { out, clamped };
}

/**
 * Clamp CAD hairline stroke widths (`<number> w`) in a PDF content stream while
 * skipping literal strings `(...)`, hex strings `<...>`, comments `%...`, and inline images.
 */
function clampPdfContentStreamLineWidths(raw: string, minStrokePt: number): { patched: string; clampedCount: number } {
  const parts: string[] = [];
  let clampedCount = 0;
  let segStart = 0;
  let i = 0;
  const len = raw.length;

  const flushPlain = (endIdx: number) => {
    if (endIdx <= segStart) return;
    const res = clampPlainSegmentWidths(raw.slice(segStart, endIdx), minStrokePt);
    parts.push(res.out);
    clampedCount += res.clamped;
  };

  while (i < len) {
    const ch = raw.charCodeAt(i);

    // Literal string (...) with nested parens and backslash escapes
    if (ch === 40) {
      flushPlain(i);
      const strStart = i;
      i++;
      let depth = 1;
      while (i < len && depth > 0) {
        const c = raw.charCodeAt(i);
        if (c === 92) {
          i += 2;
        } else if (c === 40) {
          depth++;
          i++;
        } else if (c === 41) {
          depth--;
          i++;
        } else {
          i++;
        }
      }
      parts.push(raw.slice(strStart, i));
      segStart = i;
      continue;
    }

    // Comment %...\n
    if (ch === 37) {
      flushPlain(i);
      const commentStart = i;
      while (i < len && raw.charCodeAt(i) !== 10 && raw.charCodeAt(i) !== 13) i++;
      parts.push(raw.slice(commentStart, i));
      segStart = i;
      continue;
    }

    // Hex string <...> (skip << dictionary delimiter)
    if (ch === 60 && raw.charCodeAt(i + 1) !== 60) {
      flushPlain(i);
      const hexStart = i;
      i++;
      while (i < len && raw.charCodeAt(i) !== 62) i++;
      if (i < len) i++;
      parts.push(raw.slice(hexStart, i));
      segStart = i;
      continue;
    }

    // Inline image BI ... ID ... EI (avoid touching binary payload)
    if (
      ch === 66 &&
      raw.charCodeAt(i + 1) === 73 &&
      (i === 0 || /[\s\[\]<>()/%]/.test(raw[i - 1])) &&
      i + 2 < len &&
      /\s/.test(raw[i + 2])
    ) {
      const idIdx = raw.indexOf("ID", i + 3);
      if (idIdx !== -1 && /\s/.test(raw[idIdx - 1] ?? "") && /\s/.test(raw[idIdx + 2] ?? "")) {
        let searchFrom = idIdx + 3;
        let eiIdx = -1;
        while (searchFrom < len) {
          const cand = raw.indexOf("EI", searchFrom);
          if (cand === -1) break;
          if (/\s/.test(raw[cand - 1] ?? "") && (cand + 2 >= len || /[\s\[\]<>()/%]/.test(raw[cand + 2] ?? ""))) {
            eiIdx = cand + 2;
            break;
          }
          searchFrom = cand + 2;
        }
        if (eiIdx !== -1) {
          flushPlain(i);
          parts.push(raw.slice(i, eiIdx));
          i = eiIdx;
          segStart = i;
          continue;
        }
      }
    }

    i++;
  }

  flushPlain(len);
  if (clampedCount === 0) return { patched: raw, clampedCount: 0 };
  return { patched: parts.join(""), clampedCount };
}

function patchStreamStrokeWidth(streamRef: PdfObjectLike | undefined, minStrokePt: number): void {
  if (!streamRef || !streamRef.isStream?.() || !streamRef.readStream || !streamRef.writeStream) return;
  const rawBytes = streamRef.readStream().asUint8Array();
  const raw = Buffer.from(rawBytes).toString("latin1");
  const { patched, clampedCount } = clampPdfContentStreamLineWidths(raw, minStrokePt);
  if (clampedCount > 0) {
    streamRef.writeStream(Buffer.from(patched, "latin1"));
  }
}

function safeGet(obj: PdfObjectLike | undefined, key: string | number): PdfObjectLike | undefined {
  if (!obj || obj.isNull?.()) return undefined;
  const val = obj.get(key);
  if (!val || val.isNull?.()) return undefined;
  return val;
}

function resolveObj(obj: PdfObjectLike | undefined): PdfObjectLike | undefined {
  if (!obj || obj.isNull?.()) return undefined;
  const resolved = obj.resolve ? obj.resolve() : obj;
  if (!resolved || resolved.isNull?.()) return undefined;
  return resolved;
}

function isWatermarkForm(formResolved: PdfObjectLike): boolean {
  const pieceInfo = resolveObj(safeGet(formResolved, "PieceInfo"));
  const comp = resolveObj(safeGet(pieceInfo, "ADBE_CompoundType"));
  const priv = resolveObj(safeGet(comp, "Private"));
  if (!priv) return false;
  return priv.isName?.() ? priv.asName?.() === "Watermark" : priv.toString?.() === "/Watermark";
}

function readMatrixScale(formResolved: PdfObjectLike): number {
  const matrix = resolveObj(safeGet(formResolved, "Matrix"));
  if (!matrix?.isArray?.() || (matrix.length ?? 0) < 4) return 1;
  const a = safeGet(matrix, 0)?.asNumber?.() ?? 1;
  const b = safeGet(matrix, 1)?.asNumber?.() ?? 0;
  const c = safeGet(matrix, 2)?.asNumber?.() ?? 0;
  const d = safeGet(matrix, 3)?.asNumber?.() ?? 1;
  return Math.max(Math.hypot(a, b), Math.hypot(c, d), 0.01);
}

function enhanceVectorPageLineWeights(
  doc: { asPDF?: () => PdfDocLike | null },
  pageNumber: number,
  scale: number
): void {
  const pdfDoc = doc.asPDF?.();
  if (!pdfDoc?.findPage) return;

  const pageObj = pdfDoc.findPage(pageNumber - 1);
  if (!pageObj || pageObj.isNull?.()) return;

  // Target >= ~1.4 screen pixels so CAD hairlines don't fade into pale anti-aliased gray,
  // capped at 0.55pt so tiny stroked CAD text (e.g. 4-5pt glyphs) stays sharp at low scales.
  const minStrokePt = Number(
    Math.min(MAX_MIN_STROKE_PT, Math.max(MIN_MIN_STROKE_PT, MIN_VECTOR_STROKE_PX / Math.max(scale, 0.5))).toFixed(3)
  );

  const visited = new Set<string>();

  const patchResources = (resObj: PdfObjectLike | undefined, effectiveMinPt: number) => {
    const res = resolveObj(resObj);
    if (!res?.isDictionary?.()) return;

    const extGState = resolveObj(safeGet(res, "ExtGState"));
    const makeBool = pdfDoc.newBoolean?.bind(pdfDoc);
    if (extGState?.isDictionary?.() && extGState.forEach && makeBool) {
      extGState.forEach((gsRef) => {
        const gs = resolveObj(gsRef);
        const sa = safeGet(gs, "SA");
        if (gs && sa?.isBoolean?.() && sa.asBoolean?.() === false) {
          gs.put("SA", makeBool(true));
        }
      });
    }

    const xObjects = resolveObj(safeGet(res, "XObject"));
    if (xObjects?.isDictionary?.() && xObjects.forEach) {
      xObjects.forEach((xoRef) => {
        if (!xoRef || xoRef.isNull?.()) return;
        const idKey = xoRef.toString?.() ?? "";
        if (idKey && visited.has(idKey)) return;
        if (idKey) visited.add(idKey);

        const resolved = resolveObj(xoRef);
        if (!resolved) return;
        const subtype = safeGet(resolved, "Subtype");
        const isForm = subtype?.isName?.() ? subtype.asName?.() === "Form" : subtype?.toString?.() === "/Form";
        if (!isForm || isWatermarkForm(resolved)) return;

        const formScale = readMatrixScale(resolved);
        const localMinPt = Number(Math.min(20, Math.max(0.05, effectiveMinPt / formScale)).toFixed(3));
        patchStreamStrokeWidth(xoRef, localMinPt);
        patchResources(safeGet(resolved, "Resources"), localMinPt);
      });
    }
  };

  const contentsRef = safeGet(pageObj, "Contents");
  const resolvedContents = resolveObj(contentsRef);
  if (resolvedContents?.isArray?.() && typeof resolvedContents.length === "number") {
    for (let idx = 0; idx < resolvedContents.length; idx++) {
      patchStreamStrokeWidth(safeGet(resolvedContents, idx), minStrokePt);
    }
  } else {
    patchStreamStrokeWidth(contentsRef, minStrokePt);
  }

  patchResources(safeGet(pageObj, "Resources"), minStrokePt);
}

/**
 * Fallback contrast rescue for edge cases where vector lineweight clamping couldn't reach
 * (e.g., scaled `cm` matrices inside a page stream or faded grayscale raster scans).
 * Completely no-ops on normal high-contrast documents (like ASP raster P&IDs).
 */
async function applyAdaptiveContrastIfPale(pixmap: {
  getPixels: () => Uint8Array;
  getWidth: () => number;
  getHeight: () => number;
  getNumberOfComponents: () => number;
}): Promise<Buffer | null> {
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const channels = pixmap.getNumberOfComponents();
  if (channels < 3) return null;

  const pixels = pixmap.getPixels();
  const totalPixels = width * height;
  if (totalPixels === 0) return null;

  let sampled = 0;
  let darkCount = 0;
  let paleCount = 0;
  let nonWhiteCount = 0;

  for (let p = 0; p < totalPixels; p += 16) {
    sampled++;
    const idx = p * channels;
    const lum = (pixels[idx] + pixels[idx + 1] + pixels[idx + 2]) / 3;
    if (lum < 245) nonWhiteCount++;
    if (lum < 95) darkCount++;
    else if (lum < 238) paleCount++;
  }

  const isPaleWashout =
    nonWhiteCount >= sampled * 0.0015 &&
    paleCount > darkCount * 3.5 &&
    darkCount < sampled * 0.012;

  if (!isPaleWashout) return null;

  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    lut[v] = v >= 246 ? 255 : Math.round(255 * Math.pow(v / 246, 3.2));
  }

  const out = Buffer.from(pixels);
  const totalBytes = totalPixels * channels;
  for (let idx = 0; idx < totalBytes; idx += channels) {
    out[idx] = lut[out[idx]];
    out[idx + 1] = lut[out[idx + 1]];
    out[idx + 2] = lut[out[idx + 2]];
  }

  const sharp = (await import("sharp")).default;
  return sharp(out, {
    raw: {
      width,
      height,
      channels: channels as 3 | 4,
    },
  })
    .png()
    .toBuffer();
}

export function validatePdfFile(file: File): string | null {
  if (!ALLOWED_MIME.includes(file.type) && !file.name.toLowerCase().endsWith(".pdf"))
    return "Only PDF files are allowed";
  if (file.size === 0) return "Empty file";
  const maxBytes = env.UPLOAD_MAX_PDF_MB * 1024 * 1024;
  if (file.size > maxBytes) return `File too large (max ${env.UPLOAD_MAX_PDF_MB}MB)`;
  return null;
}

export async function getPdfPageCountFromBuffer(buffer: Buffer): Promise<number> {
  const doc = await PDFDocument.load(buffer as unknown as Uint8Array, { ignoreEncryption: true });
  const n = doc.getPageCount();
  if (n === 0) throw new Error("Empty PDF: 0 pages");
  return n;
}

/**
 * Render a single PDF page to PNG using mupdf in-process.
 *
 * Previously used child_process.execFile per page (spawn Node.js subprocess + stdin/stdout
 * base64 serialization = ~300-500ms overhead per page). Now calls mupdf directly in the
 * worker process — eliminates subprocess spawn cost entirely.
 *
 * Falls back to child_process if direct mupdf import fails (e.g. platform mismatch).
 *
 * @param buffer     - Full PDF buffer
 * @param pageNumber - 1-based page number
 * @param scale      - Render scale factor. 3.0 ≈ 216 dpi (see
 *                     lib/detection/config.ts — the detection pipeline default).
 * @returns { png, width, height }
 */
export async function renderPageToPng(
  buffer: Buffer,
  pageNumber: number,
  scale = 3.0
): Promise<{ png: Buffer; width: number; height: number }> {
  try {
    // Direct in-process mupdf — no subprocess spawn overhead
    const mupdf = await import("mupdf" as string);
    const { Document, Matrix, ColorSpace } = mupdf;

    const doc = Document.openDocument(buffer, "application/pdf");
    const pageCount = doc.countPages();

    if (pageNumber < 1 || pageNumber > pageCount) {
      throw new Error(`Page ${pageNumber} out of range (${pageCount} pages)`);
    }

    // Dynamic CAD hairline guard: prevent thin vector lines (e.g. 0.06pt) from fading to pale gray
    try {
      enhanceVectorPageLineWeights(doc, pageNumber, scale);
    } catch (enhErr) {
      console.warn('[pdf-render] vector lineweight enhancement skipped:', enhErr instanceof Error ? enhErr.message : enhErr);
    }

    const page = doc.loadPage(pageNumber - 1);
    const matrix = Matrix.scale(scale, scale);
    const pixmap = page.toPixmap(matrix, ColorSpace.DeviceRGB, false);

    let png: Buffer | null = null;
    try {
      png = await applyAdaptiveContrastIfPale(pixmap);
    } catch (contrastErr) {
      console.warn('[pdf-render] adaptive contrast guard skipped:', contrastErr instanceof Error ? contrastErr.message : contrastErr);
    }
    if (!png) {
      png = Buffer.from(pixmap.asPNG());
    }

    return { png, width: pixmap.getWidth(), height: pixmap.getHeight() };
  } catch (inProcessErr) {
    // Fallback: child_process (preserves backward compat if direct import fails)
    const errMsg = inProcessErr instanceof Error ? inProcessErr.message : String(inProcessErr);
    // Re-throw range errors immediately — no point falling back
    if (errMsg.includes('out of range')) throw inProcessErr;

    console.warn(`[pdf-render] direct mupdf failed, falling back to subprocess: ${errMsg.slice(0, 200)}`);

    const payload = JSON.stringify({
      pdf: buffer.toString("base64"),
      page: pageNumber,
      scale,
    });

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile("node", [RENDER_SCRIPT], { maxBuffer: 100 * 1024 * 1024 });
      let out = "";
      let err = "";
      child.stdout?.on("data", (d: Buffer) => { out += d.toString(); });
      child.stderr?.on("data", (d: Buffer) => { err += d.toString(); });
      child.on("close", (code) => {
        if (code !== 0 && !out) reject(new Error(`render-page exited ${code}: ${err}`));
        else resolve(out);
      });
      child.stdin?.write(payload);
      child.stdin?.end();
    });

    const result = JSON.parse(stdout) as { png: string; width: number; height: number; error?: string };
    if (result.error) throw new Error(result.error);
    return { png: Buffer.from(result.png, "base64"), width: result.width, height: result.height };
  }
}
