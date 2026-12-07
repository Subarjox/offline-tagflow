/**
 * Legend Extractor (Offline-Tagflow)
 *
 * Extracts equipment/instrument symbols, names, tag patterns, and structured
 * visual fingerprints from P&ID legend sheets using 2x2 overlapping region tiling
 * + agentic disk-file writing via Antigravity CLI Headless engine.
 */

import path from 'path';
import fs from 'fs';
import sharp, { type OverlayOptions } from 'sharp';
import { getAiConfig, getActiveModelName, type AiConfig } from '@/lib/ai-config';
import { runVisionTask, isFatalVisionError, type RunVisionTaskResult } from '@/lib/ai-providers';
import { resolveValidAgyModel } from '@/lib/antigravity-headless-client';
import {
  buildRegions,
  regionPixelRect,
  mapRegionBboxToPage,
  bboxIou1000,
  type BBox1000,
} from '@/lib/detection/region/region-plan';
import {
  normalizeVisualFingerprint,
  type VisualFingerprint,
} from '@/lib/legend-visual-fingerprint';

export type { VisualFingerprint };

export interface ParsedSymbol {
  asset_type: string;
  symbol_name: string | null;
  tag_pattern: string | null;
  description: string | null;
  visual_fingerprint: VisualFingerprint | null;
  aliases: string[];
  bbox_x: number | null;
  bbox_y: number | null;
  bbox_w: number | null;
  bbox_h: number | null;
}

export type LegendProgressCallback = (info: {
  stage: 'regions' | 'catchup' | 'full' | 'chunks';
  current: number;
  total: number;
  message: string;
  pct?: number;
}) => void | Promise<void>;

export function parseJsonResponse(text: string): Record<string, unknown> {
  try {
    const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    const candidate = (jsonMatch ? jsonMatch[1] : text).trim();
    return JSON.parse(candidate);
  } catch {
    return {};
  }
}

function alnumKey(s: ParsedSymbol): string {
  const base = (s.symbol_name || s.asset_type || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return base;
}

export function dedupeSymbols(symbols: ParsedSymbol[], iouThreshold = 0.5): ParsedSymbol[] {
  const res: ParsedSymbol[] = [];
  const seenKeys = new Map<string, number>();

  for (const s of symbols) {
    const key = alnumKey(s);
    const existingIdx = key ? seenKeys.get(key) : undefined;

    if (existingIdx !== undefined) {
      // Upgrade existing entry if the new one has a visual fingerprint and old one doesn't
      if (!res[existingIdx].visual_fingerprint && s.visual_fingerprint) {
        res[existingIdx] = { ...s };
      }
      continue;
    }

    // Spatial IoU check for differently worded duplicates in overlap borders
    let spatialDupIdx = -1;
    if (s.bbox_x != null && s.bbox_y != null && s.bbox_w != null && s.bbox_h != null) {
      const boxA: BBox1000 = { x: s.bbox_x, y: s.bbox_y, width: s.bbox_w, height: s.bbox_h };
      for (let i = 0; i < res.length; i++) {
        const r = res[i];
        if (r.bbox_x == null || r.bbox_y == null || r.bbox_w == null || r.bbox_h == null) continue;
        const boxB: BBox1000 = { x: r.bbox_x, y: r.bbox_y, width: r.bbox_w, height: r.bbox_h };
        if (bboxIou1000(boxA, boxB) >= iouThreshold) {
          spatialDupIdx = i;
          break;
        }
      }
    }

    if (spatialDupIdx >= 0) {
      if (!res[spatialDupIdx].visual_fingerprint && s.visual_fingerprint) {
        res[spatialDupIdx] = { ...s };
      }
      continue;
    }

    if (key) seenKeys.set(key, res.length);
    res.push(s);
  }

  return res;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function ensureTempLegendDir(): string {
  const tempDir = path.resolve(process.cwd(), 'storage', 'legends');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }
  return tempDir;
}

function parseRawBboxTo1000(rawBbox: unknown): BBox1000 {
  let bx = 0;
  let by = 0;
  let bw = 40;
  let bh = 30;

  if (Array.isArray(rawBbox) && rawBbox.length >= 4) {
    const ymin = Number(rawBbox[0]) || 0;
    const xmin = Number(rawBbox[1]) || 0;
    const ymax = Number(rawBbox[2]) || ymin + 30;
    const xmax = Number(rawBbox[3]) || xmin + 40;
    by = ymin;
    bx = xmin;
    bh = Math.max(5, ymax - ymin);
    bw = Math.max(5, xmax - xmin);
  } else if (typeof rawBbox === 'object' && rawBbox !== null) {
    const b = rawBbox as Record<string, unknown>;
    bx = Number(b.x ?? b.xmin ?? b.left) || 0;
    by = Number(b.y ?? b.ymin ?? b.top) || 0;
    bw = Number(b.width ?? b.w ?? (b.xmax !== undefined ? Number(b.xmax) - bx : 40)) || 40;
    bh = Number(b.height ?? b.h ?? (b.ymax !== undefined ? Number(b.ymax) - by : 30)) || 30;
  }

  return {
    x: Math.max(0, Math.min(995, bx)),
    y: Math.max(0, Math.min(995, by)),
    width: Math.max(5, Math.min(1000, bw)),
    height: Math.max(5, Math.min(1000, bh)),
  };
}

function readValidDiskJsonArray(filePath: string, key: string): unknown[] | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    if (parsed && Array.isArray(parsed[key])) {
      return parsed[key] as unknown[];
    }
  } catch {
    // Ignore partial/invalid JSON on disk
  }
  return null;
}

async function runLegendAgyWithDiskRecovery(opts: {
  agyPrompt: string;
  apiPrompt: string;
  imagePaths: string[];
  aiConfig: AiConfig;
  model?: string;
  timeoutMs: number;
  logLabel: string;
  diskJsonPath: string;
  arrayKey: string;
  contextLabel: string;
}): Promise<{ items: unknown[]; agyRes: RunVisionTaskResult | null }> {
  let items: unknown[] = [];
  let agyRes: RunVisionTaskResult | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      agyRes = await runVisionTask({
        agyPrompt: opts.agyPrompt,
        apiPrompt: opts.apiPrompt,
        imagePaths: opts.imagePaths,
        aiConfig: opts.aiConfig,
        model: opts.model,
        effort: 'low',
        timeoutMs: opts.timeoutMs,
        logLabel: opts.logLabel,
      });
      if (opts.aiConfig.provider === 'agy_headless') {
        const diskArr = readValidDiskJsonArray(opts.diskJsonPath, opts.arrayKey);
        if (diskArr) items = diskArr;
      } else {
        const parsed = (agyRes.parsedJson as Record<string, unknown> | null) || parseJsonResponse(agyRes.rawResponse);
        const arr = parsed?.[opts.arrayKey];
        if (Array.isArray(arr)) items = arr;
      }
      break;
    } catch (err) {
      if (isFatalVisionError(err)) {
        throw err;
      }
      if (opts.aiConfig.provider === 'agy_headless') {
        const diskArr = readValidDiskJsonArray(opts.diskJsonPath, opts.arrayKey);
        if (diskArr) {
          items = diskArr;
          console.warn(`[legend-extract] ${opts.contextLabel} timed out/failed, recovered ${items.length} items from disk`);
          break;
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt === 1) {
        console.warn(`[legend-extract] ${opts.contextLabel} attempt 1 failed (${msg}), waiting 3.5s before retry...`);
        await new Promise((r) => setTimeout(r, 3500));
        continue;
      }
      console.error(`[legend-extract] ${opts.contextLabel} skipped after 2 attempts: ${msg}`);
    }
  }
  return { items, agyRes };
}

export async function extractLegendSymbolsFromPng(
  pngBase64: string,
  page: number,
  _pngBuffer?: Buffer,
  onProgress?: LegendProgressCallback,
): Promise<ParsedSymbol[]> {
  const tempDir = ensureTempLegendDir();
  const fullBuf = _pngBuffer || Buffer.from(pngBase64, 'base64');
  const meta = await sharp(fullBuf).metadata().catch(() => ({ width: 0, height: 0 }));
  const imgW = meta.width ?? 0;
  const imgH = meta.height ?? 0;

  // Split dense legend pages into 2x2 overlapping tiles (12% overlap) so each AGY pass
  // inspects ~25-35 crisp symbols instead of choking on an 8192-token stdout limit.
  const regions = imgW >= 400 && imgH >= 400 ? buildRegions(2, 2, 0.12) : buildRegions(1, 1, 0);
  const allSymbols: ParsedSymbol[] = [];
  const aiCfg = await getAiConfig({ force: true });
  const activeModel =
    aiCfg.provider === 'agy_headless'
      ? await resolveValidAgyModel(aiCfg.geminiModel)
      : getActiveModelName(aiCfg);

  for (let rIdx = 0; rIdx < regions.length; rIdx++) {
    const region = regions[rIdx];
    const pct = Math.round(25 + (rIdx / regions.length) * 55);
    await onProgress?.({
      stage: 'regions',
      current: rIdx + 1,
      total: regions.length,
      pct,
      message: `Menganalisis simbol legend wilayah ${rIdx + 1}/${regions.length} (${region.label}) via ${aiCfg.provider === 'agy_headless' ? 'AGY' : aiCfg.provider}...`,
    });

    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const regionImgPath = path.join(tempDir, `temp-legend-p${page}-r${rIdx}-${stamp}.png`);
    const regionJsonPath = path.join(tempDir, `temp-legend-p${page}-r${rIdx}-${stamp}.json`);

    try {
      if (regions.length > 1 && imgW > 0 && imgH > 0) {
        const rect = regionPixelRect(region, imgW, imgH);
        const cropBuf = await sharp(fullBuf)
          .extract({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })
          .png()
          .toBuffer();
        fs.writeFileSync(regionImgPath, cropBuf);
      } else {
        fs.writeFileSync(regionImgPath, fullBuf);
      }

      const normImgPath = regionImgPath.replace(/\\/g, '/');
      const normJsonPath = regionJsonPath.replace(/\\/g, '/');

      const legendInstruction = `Analyze THIS cropped P&ID legend region (${region.label}) thoroughly and extract EVERY physical equipment, valve, line/fitting, actuator, and instrument legend symbol whose graphic and label are visible here.
Skip pure text notes/revision tables that have no graphic symbol.

For each symbol, provide:
1. name: Exact symbol name printed beside the graphic (e.g. "Gate Valve", "Ball Valve", "Check Valve", "Orifice Plate", "Control Valve with Hand Wheel")
2. assetType: One of "Valve" | "Pump" | "Tank" | "Vessel" | "Instrument" | "Heat Exchanger" | "Compressor" | "Piping Component" | "other"
3. tagPattern: string e.g. "P-###", "FE-###", "PSV", or null if none
4. description: Short 1-line functional explanation
5. visualFingerprint: Structured visual anatomy describing EXACTLY what the graphic symbol looks like on THIS legend sheet so a P&ID detector can distinguish similar symbols:
   - baseShape: "bowtie" | "circle" | "diamond" | "rectangle" | "triangle" | "cylinder" | "parallel_lines" | "custom"
   - centerMark: "none" | "solid_dot" | "hollow_circle" | "diagonal_slash" | "vertical_bar" | "cross" | "letters_inside" | "custom"
   - actuator: "none" | "handwheel" | "diaphragm" | "solenoid" | "piston" | "spring" | "lever" | "motor"
   - modifiers: array of details e.g. ["directional_arrow", "flanged_ends", "solid_filled_triangles", "hollow_triangles", "dashed_line"]
   - visualSummary: One concise sentence describing the exact distinguishing graphic geometry.
6. bbox: Normalized coordinates { "x": number, "y": number, "width": number, "height": number } in 0-1000 space OF THIS CROPPED IMAGE tightly surrounding ONLY the graphic symbol itself (not the long text label beside it).`;

      const legendSchema = `{
  "symbols": [
    {
      "name": "Gate Valve",
      "assetType": "Valve",
      "tagPattern": null,
      "description": "Standard isolation gate valve",
      "visualFingerprint": {
        "baseShape": "bowtie",
        "centerMark": "none",
        "actuator": "none",
        "modifiers": ["hollow_triangles", "solid_filled_triangles"],
        "visualSummary": "Two triangles meeting vertex-to-vertex at center with no center dot or slash."
      },
      "bbox": { "x": 120, "y": 45, "width": 55, "height": 30 }
    }
  ]
}`;

      const agyPrompt = `Use your read_file tool to inspect the cropped P&ID legend region image (${region.label}) located at:
"${normImgPath}"

${legendInstruction}

SAVE YOUR RESULT DIRECTLY TO DISK:
Use your write_file tool to write compact JSON (minimal whitespace) to:
"${normJsonPath}"

JSON schema:
${legendSchema}

After calling write_file, reply "REGION_SAVED".`;

      const apiPrompt = `Inspect the attached cropped P&ID legend region image (${region.label}).

${legendInstruction}

Return ONLY valid JSON matching this schema (no markdown fences):
${legendSchema}`;

      const { items: recoveredList, agyRes: res } = await runLegendAgyWithDiskRecovery({
        agyPrompt,
        apiPrompt,
        imagePaths: [regionImgPath],
        aiConfig: aiCfg,
        model: activeModel,
        timeoutMs: 240_000,
        logLabel: `legend-p${page}-r${rIdx}`,
        diskJsonPath: regionJsonPath,
        arrayKey: 'symbols',
        contextLabel: `Page ${page} region ${rIdx + 1}`,
      });

      let rawList = recoveredList;
      if (rawList.length === 0 && res) {
        const parsed = (res.parsedJson as { symbols?: unknown[] }) || parseJsonResponse(res.rawResponse);
        if (Array.isArray(parsed?.symbols)) rawList = parsed.symbols;
      }

      console.log(`[legend-extract] Page ${page} region ${rIdx + 1}/${regions.length}: extracted ${rawList.length} raw symbols`);

      for (const item of rawList) {
        if (typeof item !== 'object' || !item) continue;
        const s = item as Record<string, unknown>;
        const localBox = parseRawBboxTo1000(s.bbox);
        const pageBox = regions.length > 1 ? mapRegionBboxToPage(localBox, region) : localBox;
        const visualFp = normalizeVisualFingerprint(s.visualFingerprint ?? s.visual_fingerprint);

        allSymbols.push({
          asset_type: String(s.assetType || 'other'),
          symbol_name: s.name ? String(s.name) : null,
          tag_pattern: s.tagPattern ? String(s.tagPattern) : null,
          description: s.description ? String(s.description) : null,
          visual_fingerprint: visualFp,
          aliases: [],
          bbox_x: pageBox.x,
          bbox_y: pageBox.y,
          bbox_w: pageBox.width,
          bbox_h: pageBox.height,
        });
      }
    } catch (err) {
      if (isFatalVisionError(err)) throw err;
      console.error(`[legend-extract] Page ${page} region ${rIdx} failed:`, err);
    } finally {
      try {
        if (fs.existsSync(regionImgPath)) fs.unlinkSync(regionImgPath);
        if (fs.existsSync(regionJsonPath)) fs.unlinkSync(regionJsonPath);
      } catch {}
    }
  }

  const deduped = dedupeSymbols(allSymbols);
  console.log(`[legend-extract] Page ${page}: ${allSymbols.length} raw -> ${deduped.length} deduped symbols`);
  return deduped;
}

/**
 * Inspect a single cropped symbol PNG via AGY and return its structured VisualFingerprint.
 * Used when a user manually re-crops or adds a symbol.
 */
export async function describeSingleLegendSymbolCrop(
  pngBuffer: Buffer,
  meta: { symbol_name: string | null; asset_type: string },
): Promise<VisualFingerprint | null> {
  const tempDir = ensureTempLegendDir();
  const tempFilePath = path.join(
    tempDir,
    `temp-crop-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`,
  );

  try {
    const prepared = await sharp(pngBuffer)
      .resize(240, 180, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
      .png()
      .toBuffer();
    fs.writeFileSync(tempFilePath, prepared);

    const normalizedPath = tempFilePath.replace(/\\/g, '/');
    const label = meta.symbol_name || meta.asset_type;

    const bodyDescPrompt = `Symbol label: "${label}" (Category: "${meta.asset_type}").

Describe the EXACT visual geometry visible inside this symbol crop so an automated P&ID detector can reliably distinguish it from visually similar symbols (e.g. Gate vs Ball vs Globe vs Check valve).

RETURN ONLY A VALID JSON OBJECT:
{
  "baseShape": "bowtie|circle|diamond|rectangle|triangle|cylinder|parallel_lines|custom",
  "centerMark": "none|solid_dot|hollow_circle|diagonal_slash|vertical_bar|cross|letters_inside|custom",
  "actuator": "none|handwheel|diaphragm|solenoid|piston|spring|lever|motor",
  "modifiers": ["directional_arrow", "flanged_ends", "solid_filled_triangles", "hollow_triangles", "dashed_line"],
  "visualSummary": "One concise sentence describing the exact graphic lines/shapes visible in this crop."
}`;

    const agyPrompt = `Use your read_file tool to inspect this cropped P&ID legend symbol image at:
"${normalizedPath}"

${bodyDescPrompt}`;

    const apiPrompt = `Inspect the attached cropped P&ID legend symbol image.

${bodyDescPrompt}`;

    const aiCfg = await getAiConfig({ force: true });
    const activeModel =
      aiCfg.provider === 'agy_headless'
        ? await resolveValidAgyModel(aiCfg.geminiModel)
        : getActiveModelName(aiCfg);
    const res = await runVisionTask({
      agyPrompt,
      apiPrompt,
      imagePaths: [tempFilePath],
      aiConfig: aiCfg,
      model: activeModel,
      effort: 'low',
      timeoutMs: 90_000,
      logLabel: 'legend-crop-describe',
    });

    const parsed =
      (res.parsedJson && typeof res.parsedJson === 'object' ? res.parsedJson : null) ||
      parseJsonResponse(res.rawResponse);
    return normalizeVisualFingerprint(parsed);
  } catch (err) {
    console.warn('[legend-extract] describeSingleLegendSymbolCrop failed:', err);
    return null;
  } finally {
    try {
      if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    } catch {}
  }
}

export interface CropDescribeInput {
  id: string;
  symbol_name: string | null;
  asset_type: string;
  pngBuffer: Buffer;
}

/**
 * Inspect existing symbol crops in batches using labeled contact-sheet grids (20 symbols/sheet).
 * Side-by-side layout lets AGY directly contrast similar symbols (e.g. Gate vs Ball vs Check valve)
 * in a single vision call, cutting 100+ symbol description time to ~1.5 minutes.
 */
export async function describeLegendSymbolCrops(
  items: CropDescribeInput[],
  onProgress?: (info: { current: number; total: number; message: string; pct: number }) => Promise<void> | void,
): Promise<Map<string, VisualFingerprint>> {
  const results = new Map<string, VisualFingerprint>();
  if (items.length === 0) return results;

  const tempDir = ensureTempLegendDir();
  const BATCH_SIZE = 20;
  const COLS = 4;
  const CELL_W = 260;
  const HEADER_H = 34;
  const IMG_H = 140;
  const CELL_H = HEADER_H + IMG_H + 8;

  const totalBatches = Math.ceil(items.length / BATCH_SIZE);
  const aiCfg = await getAiConfig({ force: true });
  const activeModel =
    aiCfg.provider === 'agy_headless'
      ? await resolveValidAgyModel(aiCfg.geminiModel)
      : getActiveModelName(aiCfg);

  for (let bIdx = 0; bIdx < totalBatches; bIdx++) {
    const batch = items.slice(bIdx * BATCH_SIZE, (bIdx + 1) * BATCH_SIZE);
    const rows = Math.ceil(batch.length / COLS);
    const sheetW = COLS * CELL_W;
    const sheetH = rows * CELL_H;

    await onProgress?.({
      current: bIdx * BATCH_SIZE,
      total: items.length,
      pct: Math.round(10 + (bIdx / totalBatches) * 80),
      message: `Menganalisis ciri visual simbol batch ${bIdx + 1}/${totalBatches} (${batch.length} simbol)...`,
    });

    const stamp = `${Date.now()}-${bIdx}`;
    const sheetPath = path.join(tempDir, `temp-sheet-${stamp}.png`);
    const outJsonPath = path.join(tempDir, `temp-sheet-${stamp}.json`);

    try {
      const composites: OverlayOptions[] = [];

      for (let i = 0; i < batch.length; i++) {
        const col = i % COLS;
        const row = Math.floor(i / COLS);
        const left = col * CELL_W;
        const top = row * CELL_H;

        const rawTitle = `[#${i}] ${batch[i].symbol_name || batch[i].asset_type}`;
        const label = escapeXml(rawTitle.slice(0, 32));

        const headerSvg = Buffer.from(
          `<svg width="${CELL_W}" height="${CELL_H}">
            <rect x="2" y="2" width="${CELL_W - 4}" height="${CELL_H - 4}" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5" rx="4"/>
            <rect x="2" y="2" width="${CELL_W - 4}" height="${HEADER_H}" fill="#f1f5f9" rx="4"/>
            <text x="10" y="23" font-family="Arial, sans-serif" font-size="13" font-weight="bold" fill="#0f172a">${label}</text>
          </svg>`,
        );
        composites.push({ input: headerSvg, top, left });

        try {
          const thumb = await sharp(batch[i].pngBuffer)
            .resize(CELL_W - 20, IMG_H - 12, {
              fit: 'contain',
              background: { r: 255, g: 255, b: 255, alpha: 1 },
            })
            .png()
            .toBuffer();
          composites.push({ input: thumb, top: top + HEADER_H + 6, left: left + 10 });
        } catch {
          // Leave cell blank if corrupt PNG
        }
      }

      const sheetBuf = await sharp({
        create: {
          width: sheetW,
          height: sheetH,
          channels: 3,
          background: { r: 248, g: 250, b: 252 },
        },
      })
        .composite(composites)
        .png()
        .toBuffer();

      fs.writeFileSync(sheetPath, sheetBuf);

      const legendList = batch
        .map((it, idx) => `- #${idx}: "${it.symbol_name || it.asset_type}" (Category: ${it.asset_type})`)
        .join('\n');

      const batchCorePrompt = `This grid contains ${batch.length} cropped symbols from a single company's P&ID legend, labeled [#0] through [#${batch.length - 1}]:
${legendList}

Compare the symbols side-by-side and extract a crisp, discriminating visual fingerprint for EVERY index (0 to ${batch.length - 1}) so an automated P&ID detector can tell similar symbols apart on dense drawings (especially valves with similar bowtie bodies, filled vs hollow shapes, diagonal slashes, actuators, or arrows).`;

      const batchSchema = `{
  "items": [
    {
      "index": 0,
      "baseShape": "bowtie|circle|diamond|rectangle|triangle|cylinder|parallel_lines|custom",
      "centerMark": "none|solid_dot|hollow_circle|diagonal_slash|vertical_bar|cross|letters_inside|custom",
      "actuator": "none|handwheel|diaphragm|solenoid|piston|spring|lever|motor",
      "modifiers": ["directional_arrow", "flanged_ends", "solid_filled_triangles", "hollow_triangles", "dashed_line"],
      "visualSummary": "Concise visual description contrasting how THIS symbol looks compared to neighbors."
    }
  ]
}`;

      const agyPrompt = `Use your read_file tool to inspect the labeled legend symbol contact sheet at:
"${sheetPath.replace(/\\/g, '/')}"

${batchCorePrompt}

Use your write_file tool to write the complete JSON to:
"${outJsonPath.replace(/\\/g, '/')}"

Schema:
${batchSchema}

After calling write_file, reply "SHEET_DONE".`;

      const apiPrompt = `Inspect the attached labeled legend symbol contact sheet image.

${batchCorePrompt}

Return ONLY valid JSON matching this schema (no markdown fences):
${batchSchema}`;

      const { items: recoveredItems, agyRes } = await runLegendAgyWithDiskRecovery({
        agyPrompt,
        apiPrompt,
        imagePaths: [sheetPath],
        aiConfig: aiCfg,
        model: activeModel,
        timeoutMs: 240_000,
        logLabel: `legend-describe-b${bIdx}`,
        diskJsonPath: outJsonPath,
        arrayKey: 'items',
        contextLabel: `Describe batch ${bIdx + 1}`,
      });

      let rawItems = recoveredItems;
      if (rawItems.length === 0 && agyRes) {
        const parsedOut =
          (agyRes.parsedJson as { items?: unknown[] }) || parseJsonResponse(agyRes.rawResponse);
        if (Array.isArray(parsedOut?.items)) rawItems = parsedOut.items;
      }

      for (const entry of rawItems) {
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as Record<string, unknown>;
        const idx = Number(obj.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= batch.length) continue;
        const fp = normalizeVisualFingerprint(obj);
        if (fp) {
          results.set(batch[idx].id, fp);
        }
      }
    } catch (err) {
      if (isFatalVisionError(err)) throw err;
      console.warn(`[legend-extract] Batch ${bIdx} describe failed:`, err);
    } finally {
      try {
        if (fs.existsSync(sheetPath)) fs.unlinkSync(sheetPath);
        if (fs.existsSync(outJsonPath)) fs.unlinkSync(outJsonPath);
      } catch {}
    }
  }

  return results;
}

export async function extractLegendSymbolsRobust(
  pngBase64: string,
  page: number,
  _cropChunk?: (pngB64: string, box: { x: number; y: number; width: number; height: number }) => Promise<string | null>,
  extractFn?: (b64: string, p: number) => Promise<ParsedSymbol[]>,
  onProgress?: LegendProgressCallback,
): Promise<{ symbols: ParsedSymbol[]; strategy: 'full' | 'chunked' }> {
  const symbols = extractFn
    ? await extractFn(pngBase64, page)
    : await extractLegendSymbolsFromPng(pngBase64, page, undefined, onProgress);
  return { symbols, strategy: 'chunked' };
}
