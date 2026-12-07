/**
 * Antigravity Headless P&ID Detection Runner (Offline-Tagflow)
 *
 * High-performance pipeline:
 * 1. Config-driven high-DPI rendering & adaptive multi-region tiling (`gridForAspect` + `cropRegionToBuffer`).
 * 2. Compact Legend Context + Optional Visual Contact Sheet (`composeLabeledContactSheet`) to eliminate prompt bloat.
 * 3. Agentic Disk-File Tool Writing to bypass LLM stdout token limits.
 * 4. Deterministic Legend Binding (`L#` alias -> UUID, `symbol_name`, `tag_pattern`) & Canonical Naming.
 * 5. Global Coordinate Remapping & Cross-Tile Spatial/Alnum Deduplication.
 * 6. Dual Ingestion to `detections` and `detection_mdo_records` with zero hardcoded site/type literals.
 */
import { v4 as uuidv4 } from 'uuid';
import PQueue from 'p-queue';
import path from 'path';
import fs from 'fs';
import db from '@/lib/db';
import { getFile, saveFile } from '@/lib/storage';
import { renderPageToPng } from '@/lib/pdf-render';
import { env } from '@/lib/env';
import { getTuning } from '@/lib/tuning';
import { getAiConfig, getActiveApiKey, getActiveModelName } from '@/lib/ai-config';
import {
  runVisionTask,
  isFatalVisionError,
  VisionFatalError,
  type RunVisionTaskResult,
} from '@/lib/ai-providers';
import {
  resolveValidAgyModel,
  AgyCancelledError,
  AgyFatalError,
  getAgyUsage,
  clearAgyUsageCache,
} from '@/lib/antigravity-headless-client';
import {
  buildRegions,
  gridForAspect,
  mapRegionBboxToPage,
  type Region,
  type BBox1000,
} from '@/lib/detection/region/region-plan';
import { cropRegionToBuffer } from '@/lib/detection/region/region-crop';
import {
  findDuplicates,
  type DuplicateRow,
  DEFAULT_DUPLICATE_CONFIG,
} from '@/lib/detection/duplicate-detection';
import { suggestAbbreviation } from '@/lib/tag-generator';
import {
  formatCompactGeometryTag,
  getVisualFingerprint,
} from '@/lib/legend-visual-fingerprint';
import {
  composeLabeledContactSheet,
  type LabeledContactSheetItem,
} from '@/lib/legend-contact-sheet';
import {
  loadLegendSymbolsForIds,
  isPhysicalPromptLegendSymbol,
  stripLegendFootnoteSuffix,
  bindDetectionToLegend,
  resolveCanonicalNaming,
  normalizeAssetTag,
  type LegendSymbolRecord,
} from '@/lib/legend-binding';

interface RawDetectedItem {
  asset_tag?: string | null;
  tag?: string | null;
  asset_type?: string | null;
  type?: string | null;
  legend_symbol_id?: string | null;
  equipment_class?: string | null;
  description?: string | null;
  desc?: string | null;
  service?: string | null;
  size?: string | null;
  from_ref?: string | null;
  to_ref?: string | null;
  of_or_at_ref?: string | null;
  main_equipment?: string | null;
  bbox?: { x: number; y: number; width: number; height: number } | [number, number, number, number];
  box?: { x: number; y: number; width: number; height: number } | [number, number, number, number];
  confidence?: number;
  conf?: number;
}

interface NormalizedCandidate {
  tempId: string;
  assetTag: string | null;
  assetType: string;
  shortType: string;
  equipmentName: string;
  legendId: string | null;
  legendSymbolId: string | null;
  bindMethod: string | null;
  equipmentClass: string;
  description: string;
  service: string | null;
  size: string | null;
  fromRef: string | null;
  toRef: string | null;
  ofOrAtRef: string | null;
  mainEquipment: string | null;
  globalBbox: BBox1000;
  confidence: number;
  regionIndex: number;
}

interface ExistingPageDetection {
  id: string;
  asset_tag: string | null;
  asset_type: string | null;
  confidence: number | null;
  legend_symbol_id: string | null;
  bbox_x: number | null;
  bbox_y: number | null;
  bbox_w: number | null;
  bbox_h: number | null;
  review_status: string | null;
  detection_status: string | null;
}

function isConfirmedOrApproved(row: Pick<ExistingPageDetection, 'review_status' | 'detection_status'>): boolean {
  const rev = (row.review_status || '').toUpperCase();
  const det = (row.detection_status || '').toUpperCase();
  return rev === 'APPROVED' || det === 'CONFIRMED' || det === 'MANUAL';
}

function buildExistingRegionPromptBlock(
  existing: ExistingPageDetection[],
  region: Region,
  maxItems = 45,
): string {
  if (existing.length === 0 || region.w <= 0 || region.h <= 0) return '';
  const rx0 = region.x * 1000;
  const ry0 = region.y * 1000;
  const rx1 = (region.x + region.w) * 1000;
  const ry1 = (region.y + region.h) * 1000;

  const inside = existing.filter((row) => {
    if (row.bbox_x == null || row.bbox_y == null) return false;
    const cx = row.bbox_x + (row.bbox_w ?? 20) / 2;
    const cy = row.bbox_y + (row.bbox_h ?? 20) / 2;
    return cx >= rx0 && cx <= rx1 && cy >= ry0 && cy <= ry1;
  });

  if (inside.length === 0) return '';

  const sorted = [...inside].sort((a, b) => {
    const aApp = isConfirmedOrApproved(a) ? 1 : 0;
    const bApp = isConfirmedOrApproved(b) ? 1 : 0;
    if (aApp !== bApp) return bApp - aApp;
    const aTag = a.asset_tag ? 1 : 0;
    const bTag = b.asset_tag ? 1 : 0;
    return bTag - aTag;
  });

  const shown = sorted.slice(0, maxItems);
  const lines = shown.map((row) => {
    const lx = Math.max(0, Math.min(999, Math.round((((row.bbox_x ?? 0) / 1000 - region.x) / region.w) * 1000)));
    const ly = Math.max(0, Math.min(999, Math.round((((row.bbox_y ?? 0) / 1000 - region.y) / region.h) * 1000)));
    const lw = Math.max(1, Math.round((((row.bbox_w ?? 20) / 1000) / region.w) * 1000));
    const lh = Math.max(1, Math.round((((row.bbox_h ?? 20) / 1000) / region.h) * 1000));
    const status = isConfirmedOrApproved(row) ? 'APPROVED' : 'EXISTING';
    const tag = row.asset_tag?.trim() || 'untagged';
    const type = row.asset_type || 'Asset';
    return `- [${status}] ${tag} | ${type} @ local(${lx},${ly},${lw}x${lh})`;
  });

  const extra = sorted.length > shown.length ? `\n... and ${sorted.length - shown.length} more already saved in this region.` : '';
  return `\nALREADY DETECTED / APPROVED IN THIS REGION (DO NOT re-extract or duplicate these; only extract MISSING assets not already listed here):\n${lines.join('\n')}${extra}\n`;
}

function legendPriorityRank(s: LegendSymbolRecord): number {
  const t = s.asset_type.toLowerCase();
  if (t === 'valve') return 0;
  if (t === 'piping component') return 1;
  if (t === 'vessel' || t === 'equipment') return 2;
  if (t === 'instrument') return 3;
  return 4;
}

/**
 * Build an ultra-compact legend reference block using short alias keys (`L1`, `L2`, ...)
 * and concise geometry markers only for lookalike symbols (avoiding 30KB prose walls).
 */
export function buildCompactLegendPromptContext(legendSymbols: LegendSymbolRecord[]): {
  legendContext: string;
  typeGuidance: string;
  classGuidance: string;
  orderedSymbols: LegendSymbolRecord[];
  aliasToId: Map<string, string>;
  idToAlias: Map<string, string>;
} {
  const dynamicClasses = Array.from(new Set(legendSymbols.map((s) => s.asset_type).filter(Boolean)));
  const classGuidance =
    dynamicClasses.length > 0
      ? dynamicClasses.map((c) => `"${c}"`).join(' | ')
      : '"Piping Component" | "Static Vessel" | "Rotating Equipment" | "Instrumentation" | "Package"';

  const aliasToId = new Map<string, string>();
  const idToAlias = new Map<string, string>();

  if (legendSymbols.length === 0) {
    return {
      legendContext: '',
      typeGuidance:
        'Use standard P&ID equipment/valve/instrument category names matching the drawn symbols (plus "Piping Line" for line number callouts).',
      classGuidance,
      orderedSymbols: [],
      aliasToId,
      idToAlias,
    };
  }

  const physicalOnly = legendSymbols.filter(isPhysicalPromptLegendSymbol);
  const promptPool = physicalOnly.length > 0 ? physicalOnly : legendSymbols;

  const orderedSymbols = [...promptPool].sort((a, b) => {
    const rDiff = legendPriorityRank(a) - legendPriorityRank(b);
    if (rDiff !== 0) return rDiff;
    return (a.symbol_name || a.asset_type).localeCompare(b.symbol_name || b.asset_type);
  });

  const contrastLines: string[] = [];
  const legendLines: string[] = [];

  for (let i = 0; i < orderedSymbols.length; i++) {
    const s = orderedSymbols[i];
    const alias = `L${i + 1}`;
    aliasToId.set(alias.toUpperCase(), s.id);
    idToAlias.set(s.id, alias);

    const name = stripLegendFootnoteSuffix(s.symbol_name || s.asset_type) || (s.symbol_name || s.asset_type).trim();
    const pat = s.tag_pattern && s.tag_pattern.toLowerCase() !== 'none' ? ` (${s.tag_pattern})` : '';

    // Attach concise geometry cue only for valves / twin shapes to avoid bloating all lines
    const fp = getVisualFingerprint(s.computed_features);
    const compactGeo = formatCompactGeometryTag(s.computed_features);
    const isValveTwin =
      s.asset_type.toLowerCase() === 'valve' &&
      fp &&
      (fp.base_shape === 'bowtie' || name.toUpperCase().includes('CHECK'));

    if (isValveTwin && compactGeo) {
      contrastLines.push(`- ${alias} | ${name}${pat} [${compactGeo}]`);
      legendLines.push(`- ${alias} | [${s.asset_type}] ${name}${pat} [${compactGeo}]`);
    } else {
      legendLines.push(`- ${alias} | [${s.asset_type}] ${name}${pat}`);
    }
  }

  const contrastBlock =
    contrastLines.length > 0
      ? `\nVALVE SHAPE DISTINCTION (Check tiny center circle/dot/diagonal carefully before picking a bowtie type):\n${contrastLines.join('\n')}`
      : '';

  return {
    legendContext: `${contrastBlock}\n\nLEGEND INDEX (Return short code L# in legend_symbol_id):\n${legendLines.join('\n')}`,
    typeGuidance:
      'Use matching symbol_name and L# code from LEGEND INDEX above for matched valves/fittings/instruments. For generic mounting bubbles (e.g. "INSTRUMENT - LOCALLY MOUNTED"), keep its L# code and state the specific ISA function name (e.g. "Pressure Indicator") in description/asset_type. For tagged major equipment absent from legend (Compressor, Scrubber, Vessel, Tank, Pump, Exchanger), always extract them using the drawing title and legend_symbol_id: null.',
    classGuidance,
    orderedSymbols,
    aliasToId,
    idToAlias,
  };
}

async function buildJobVisualLegendSheet(
  jobDir: string,
  orderedSymbols: LegendSymbolRecord[],
  idToAlias: Map<string, string>,
  maxSymbols = 35,
): Promise<string | null> {
  const candidates = orderedSymbols
    .filter((s) => Boolean(s.reference_image_url) && s.asset_type.toLowerCase() !== 'instrument')
    .slice(0, maxSymbols);

  if (candidates.length === 0) return null;

  const items: LabeledContactSheetItem[] = [];
  for (const sym of candidates) {
    if (!sym.reference_image_url) continue;
    try {
      const pngBuffer = (await getFile(sym.reference_image_url)) as unknown as Buffer;
      if (Buffer.isBuffer(pngBuffer) && pngBuffer.length > 0) {
        const alias = idToAlias.get(sym.id) ?? '';
        const cleanLabel = stripLegendFootnoteSuffix(sym.symbol_name || sym.asset_type) || (sym.symbol_name || sym.asset_type);
        items.push({
          label: `${alias ? `[${alias}] ` : ''}${cleanLabel}`,
          pngBuffer,
        });
      }
    } catch {
      // Skip unreadable legend crop
    }
  }

  if (items.length === 0) return null;

  const sheetBuf = await composeLabeledContactSheet(items, {
    cols: 5,
    cellW: 210,
    headerH: 28,
    imgH: 90,
  });
  if (!sheetBuf) return null;

  const sheetDiskPath = path.resolve(jobDir, 'legend-visual-guide.png');
  fs.writeFileSync(sheetDiskPath, sheetBuf);
  return sheetDiskPath.replace(/\\/g, '/');
}

function readValidDiskDetections(jsonPath: string): RawDetectedItem[] | null {
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
    if (parsed && Array.isArray(parsed.detections)) {
      return parsed.detections as RawDetectedItem[];
    }
  } catch {
    // Ignore partial/invalid JSON on disk
  }
  return null;
}

export async function runAgyDetectionJob(
  jobId: string,
  opts?: {
    customRegions?: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
      page?: number;
      label?: string;
    }>;
    signal?: AbortSignal;
  },
): Promise<void> {
  const signal = opts?.signal;
  const jobAbortController = new AbortController();
  const onParentAbort = () => jobAbortController.abort();
  if (signal) {
    if (signal.aborted) jobAbortController.abort();
    else signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const runnerSignal = jobAbortController.signal;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  console.log(`[agy-runner] Starting job ${jobId}...`);

  try {
    if (signal?.aborted) {
      throw new AgyCancelledError();
    }

    await db.query('ALTER TABLE detection_jobs ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ').catch(() => {});

    const aiCfg = await getAiConfig({ force: true });

    // Pre-flight check: AGY CLI uses tiered quota guard (<= 5% Full Scan, <= 2% Region);
    // HTTP API Key providers skip AGY quota and only verify an API key exists.
    if (aiCfg.provider === 'agy_headless') {
      const preUsage = await getAgyUsage(true);
      const isCustomModePre = (opts?.customRegions?.length ?? 0) > 0;
      const preBlocked = isCustomModePre
        ? preUsage.isExhausted || ((opts?.customRegions?.length ?? 0) > 2 && preUsage.isFullScanBlocked)
        : preUsage.isFullScanBlocked;
      if (preUsage.available && preBlocked) {
        throw new AgyFatalError(
          'QUOTA_EXCEEDED',
          preUsage.fullScanBlockedMessage || preUsage.exhaustedMessage || 'Kuota Antigravity CLI tidak mencukupi untuk scan ini.',
        );
      }
    } else if (!getActiveApiKey(aiCfg)) {
      throw new VisionFatalError(
        'MISSING_API_KEY',
        `API Key untuk provider "${aiCfg.provider}" belum dikonfigurasi di Settings.`,
      );
    }

    // 1. Mark status PROCESSING (unless already cancelled) and start 30s heartbeat
    const startRes = await db.query(
      "UPDATE detection_jobs SET status='PROCESSING', started_at=NOW(), heartbeat_at=NOW(), progress_pct=5 WHERE id=$1 AND status <> 'CANCELLED' RETURNING id",
      [jobId],
    );
    if (startRes.rows.length === 0) {
      console.log(`[agy-runner] Job ${jobId} already cancelled before start.`);
      return;
    }

    heartbeatTimer = setInterval(() => {
      db.query("UPDATE detection_jobs SET heartbeat_at=NOW() WHERE id=$1 AND status='PROCESSING'", [jobId]).catch(() => {});
    }, 30_000);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

    // 2. Fetch job & document context (zero hardcoded facility/site names)
    const jobRes = await db.query<{
      id: string;
      document_id: string;
      legend_id: string | null;
      legend_ids: string[] | null;
      filename: string;
      file_path: string;
      page_count: number | null;
    }>(
      `SELECT j.id, j.document_id, j.legend_id, j.legend_ids, d.filename, d.file_path, d.page_count
       FROM detection_jobs j
       JOIN documents d ON d.id = j.document_id
       WHERE j.id = $1`,
      [jobId],
    );

    if (jobRes.rows.length === 0) {
      throw new Error(`Job ${jobId} or associated document not found.`);
    }

    const job = jobRes.rows[0];
    const documentId = job.document_id;
    const filename = job.filename;
    const filePath = job.file_path;
    const totalPages = Math.max(1, Number(job.page_count) || 1);

    const jobDir = path.resolve(process.cwd(), 'storage', 'jobs', jobId);
    if (!fs.existsSync(jobDir)) {
      fs.mkdirSync(jobDir, { recursive: true });
    }

    // 3. Load PDF buffer
    const pdfBuffer = await getFile(filePath);

    // 4. Load runtime tuning, AI model/effort & legend symbols
    const tuning = await getTuning({ force: true });
    const activeModel =
      aiCfg.provider === 'agy_headless'
        ? await resolveValidAgyModel(aiCfg.geminiModel)
        : getActiveModelName(aiCfg);
    const activeEffort = aiCfg.effort || env.AGY_DETECTION_EFFORT;
    const regionConcurrency = Math.max(1, Math.min(6, Math.round(tuning.regions.concurrency || env.AGY_REGION_CONCURRENCY)));
    console.log(
      `[agy-runner] Runtime config: provider=${aiCfg.provider}, model=${activeModel || 'cli-default'}, effort=${activeEffort}, regionConcurrency=${regionConcurrency}`,
    );

    const legendIds: string[] = Array.from(
      new Set([
        ...(Array.isArray(job.legend_ids) ? job.legend_ids : []),
        ...(job.legend_id ? [job.legend_id] : []),
      ].filter(Boolean)),
    );
    const legendSymbols = await loadLegendSymbolsForIds(legendIds);
    const {
      legendContext,
      typeGuidance,
      classGuidance,
      orderedSymbols,
      aliasToId,
      idToAlias,
    } = buildCompactLegendPromptContext(legendSymbols);

    const visualSheetPath = await buildJobVisualLegendSheet(jobDir, orderedSymbols, idToAlias);
    const visualSheetHint = visualSheetPath
      ? `\nReference Visual Sheet (optional crop comparison for twin valve/fitting symbols): "${visualSheetPath}"`
      : '';

    let totalDetectionsCount = 0;

    // 5. Loop per page
    for (let page = 1; page <= totalPages; page++) {
      if (signal?.aborted) throw new AgyCancelledError();
      const renderScale = tuning.detection.renderScale;
      console.log(`[agy-runner] Rendering page ${page}/${totalPages} for document ${filename} at scale=${renderScale}...`);

      let rendered: { png: Buffer; width: number; height: number };
      try {
        rendered = await renderPageToPng(pdfBuffer, page, renderScale);
      } catch (renderErr) {
        console.warn(`[agy-runner] Failed to render page ${page} with mupdf, skipping:`, renderErr);
        continue;
      }

      const pageImageName = `pages/doc-${documentId}-p${page}.png`;
      await saveFile(pageImageName, rendered.png);

      const pageRowId = uuidv4();
      const pageRow = await db.query<{ id: string }>(
        `INSERT INTO document_pages (id, document_id, page_number, image_path, width, height)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (document_id, page_number)
         DO UPDATE SET image_path=$4, width=$5, height=$6
         RETURNING id`,
        [pageRowId, documentId, page, pageImageName, rendered.width, rendered.height],
      );
      const documentPageId = pageRow.rows[0]?.id || pageRowId;

      // Pre-scan existing non-rejected (especially APPROVED/CONFIRMED/MANUAL) detections on this page
      // so both the per-region AI prompt and post-scan dedupe skip already-verified assets.
      const existingRes = await db.query<ExistingPageDetection>(
        `SELECT id, asset_tag, asset_type, confidence, legend_symbol_id,
                bbox_x, bbox_y, bbox_w, bbox_h, review_status, detection_status
         FROM detections
         WHERE document_id = $1
           AND COALESCE(pid_page, 1) = $2
           AND COALESCE(review_status, 'PENDING') <> 'REJECTED'
           AND COALESCE(detection_status, 'DETECTED') <> 'REJECTED'`,
        [documentId, page],
      );
      const existingPageDetections = existingRes.rows;

      const customPageBoxes = (opts?.customRegions ?? []).filter(
        (box) => (box.page ?? 1) === page,
      );
      const isCustomRegionMode = (opts?.customRegions?.length ?? 0) > 0;
      if (isCustomRegionMode && customPageBoxes.length === 0) {
        continue;
      }

      const grid =
        tuning.regions.cols > 0 && tuning.regions.rows > 0
          ? { cols: tuning.regions.cols, rows: tuning.regions.rows }
          : gridForAspect(rendered.width, rendered.height);
      const regions: Region[] = isCustomRegionMode
        ? customPageBoxes.map((box, idx) => {
            const x = Math.max(0, Math.min(0.99, box.x / 1000));
            const y = Math.max(0, Math.min(0.99, box.y / 1000));
            const w = Math.max(0.01, Math.min(1 - x, box.width / 1000));
            const h = Math.max(0.01, Math.min(1 - y, box.height / 1000));
            return {
              label: box.label || `screenshot ${idx + 1}/${customPageBoxes.length}`,
              x,
              y,
              w,
              h,
              index: idx,
            };
          })
        : tuning.regions.mode === 'page'
          ? buildRegions(1, 1, 0)
          : buildRegions(grid.cols, grid.rows, tuning.regions.overlap);

      console.log(
        isCustomRegionMode
          ? `[agy-runner] Page ${page} (${rendered.width}x${rendered.height}px): Region-Screenshot mode (${regions.length} user boxes, concurrency=${regionConcurrency})...`
          : `[agy-runner] Page ${page} (${rendered.width}x${rendered.height}px): Splitting into ${regions.length} crops (${grid.cols}x${grid.rows}, overlap=${tuning.regions.overlap}, concurrency=${regionConcurrency})...`,
      );

      const regionCandidates: NormalizedCandidate[][] = Array.from({ length: regions.length }, () => []);
      const regionQueue = new PQueue({ concurrency: regionConcurrency });
      let completedRegions = 0;
      let nonEmptyRegions = 0;
      let failedRegions = 0;
      let lastRegionError = '';
      let fatalRegionError: AgyFatalError | VisionFatalError | null = null;

      const regionTasks = regions.map((region, rIdx) =>
        regionQueue.add(async () => {
          if (runnerSignal.aborted || fatalRegionError) return;

          const cropped = await cropRegionToBuffer(rendered.png, region, {
            minWidth: tuning.regions.cropMinWidth,
            maxWidth: tuning.regions.cropMaxWidth,
          });
          if (!cropped) {
            completedRegions += 1;
            console.warn(`[agy-runner] Page ${page} | Region ${rIdx + 1}/${regions.length} skipped (empty crop)`);
            return;
          }
          nonEmptyRegions += 1;

          const regionImageName = `page-${page}-region-${rIdx}.png`;
          const regionImageDiskPath = path.resolve(jobDir, regionImageName);
          fs.writeFileSync(regionImageDiskPath, cropped.buffer);

          const regionJsonName = `detections-page-${page}-region-${rIdx}.json`;
          const regionJsonDiskPath = path.resolve(jobDir, regionJsonName);
          const normalizedJsonPath = regionJsonDiskPath.replace(/\\/g, '/');

          console.log(
            `[agy-runner] Page ${page} | Region ${rIdx + 1}/${regions.length} (${region.label}, ${cropped.width}x${cropped.height}px) -> ${regionImageDiskPath}`,
          );

          const existingRegionContext = buildExistingRegionPromptBlock(existingPageDetections, region);

          const regionTaskCore = `Analyze region (${region.label}) of "${filename}" (Page ${page}). Extract EVERY real physical asset below (ignore random drafting lines/border grid ticks):
1. Tagged Major Process Equipment (Compressors, Vessels, Scrubbers, Separators, Tanks, Exchangers, Pumps) — always extract even if absent from the legend!
2. Tagged Valves & Instruments (control/safety valves, gauges/transmitters/switches/orifices).
3. Untagged Manual Valves & Inline Fittings (asset_tag: null). Inspect valve center marks closely before labeling!
4. Piping Lines (line number callouts) as asset_type: "Piping Line".
${legendContext}${existingRegionContext}

Fields per item (bbox in local 0-1000 space of THIS crop):
- asset_tag: Exact tag text beside symbol, or null (never put empty string, NC/NO/LO/LC status, bare pipe size, or type name).
- asset_type: ${typeGuidance}
- legend_symbol_id: Short code (e.g. "L1") from LEGEND INDEX above, or null.
- equipment_class: ${classGuidance}.
- size, description, from_ref, to_ref, of_or_at_ref, bbox: {x,y,width,height}, confidence (0.70-0.99).`;

          const regionSchema = `{"region_index":${rIdx},"detections":[{"asset_tag":null,"asset_type":"Symbol Name","legend_symbol_id":"L1","equipment_class":"Piping Component","size":null,"description":"Concise title","from_ref":null,"to_ref":null,"of_or_at_ref":null,"bbox":{"x":100,"y":200,"width":25,"height":20},"confidence":0.95}]}`;

          const agyPrompt = `Use your read_file tool to inspect the P&ID crop image:
"${regionImageDiskPath.replace(/\\/g, '/')}"${visualSheetHint}

${regionTaskCore}

Write compact single-line JSON (no indentation) via write_file directly to:
"${normalizedJsonPath}"

Schema:
${regionSchema}

Then reply "REGION_SAVED".`;

          const apiVisualNote = visualSheetPath
            ? '\nImage 1 is the P&ID crop to inspect. Image 2 is the Reference Visual Legend Sheet for twin valve/fitting comparison.'
            : '\nThe attached image is the P&ID crop to inspect.';

          const apiPrompt = `Inspect the attached P&ID crop image.${apiVisualNote}

${regionTaskCore}

Return ONLY compact valid JSON matching this schema (no markdown fences):
${regionSchema}`;

          const regionImagePaths = visualSheetPath
            ? [regionImageDiskPath, visualSheetPath]
            : [regionImageDiskPath];

          let agyRes: RunVisionTaskResult | null = null;
          let rawItems: RawDetectedItem[] = [];
          let regionSucceeded = false;

          for (let attempt = 1; attempt <= 2; attempt++) {
            if (runnerSignal.aborted || fatalRegionError) return;
            try {
              agyRes = await runVisionTask({
                agyPrompt,
                apiPrompt,
                imagePaths: regionImagePaths,
                aiConfig: aiCfg,
                model: activeModel,
                effort: activeEffort,
                timeoutMs: 360_000,
                logLabel: `detection-p${page}-r${rIdx}`,
                signal: runnerSignal,
              });
              if (aiCfg.provider === 'agy_headless') {
                const diskRecovered = readValidDiskDetections(regionJsonDiskPath);
                if (diskRecovered) {
                  rawItems = diskRecovered;
                  console.log(`[agy-runner] Loaded ${rawItems.length} items from disk: ${regionJsonName}`);
                }
              }
              regionSucceeded = true;
              break;
            } catch (regionErr) {
              if (isFatalVisionError(regionErr)) {
                if (!fatalRegionError) fatalRegionError = regionErr as AgyFatalError | VisionFatalError;
                jobAbortController.abort();
                return;
              }
              if (regionErr instanceof AgyCancelledError || signal?.aborted) {
                throw regionErr;
              }
              if (runnerSignal.aborted && fatalRegionError) {
                return;
              }
              const errMsg = regionErr instanceof Error ? regionErr.message : String(regionErr);
              if (aiCfg.provider === 'agy_headless') {
                const diskRecovered = readValidDiskDetections(regionJsonDiskPath);
                if (diskRecovered) {
                  rawItems = diskRecovered;
                  regionSucceeded = true;
                  console.warn(
                    `[agy-runner] Region ${rIdx} failed/timed out (${errMsg}), but recovered ${rawItems.length} valid items from disk: ${regionJsonName}`,
                  );
                  break;
                }
              }
              lastRegionError = errMsg;
              if (attempt === 1 && !runnerSignal.aborted && !fatalRegionError) {
                console.warn(`[agy-runner] Region ${rIdx} attempt 1 failed (${errMsg}), waiting 4s before retry...`);
                await new Promise((r) => setTimeout(r, 4000));
                continue;
              }
              failedRegions += 1;
              console.error(`[agy-runner] Region ${rIdx} skipped after 2 attempts: ${errMsg}`);
            }
          }

          if (runnerSignal.aborted || fatalRegionError) return;

          completedRegions += 1;
          const overallProgress = Math.round(
            10 + ((page - 1) / totalPages) * 75 + (completedRegions / regions.length) * (75 / totalPages),
          );
          await db.query(
            "UPDATE detection_jobs SET progress_pct=$1, heartbeat_at=NOW() WHERE id=$2 AND status <> 'CANCELLED'",
            [overallProgress, jobId],
          );

          if (agyRes) {
            console.log(`[agy-runner] Region ${rIdx} completed in ${agyRes.durationSeconds.toFixed(1)}s (Status: ${agyRes.status})`);
          }

          if (!regionSucceeded) return;

          if (rawItems.length === 0 && agyRes?.parsedJson && typeof agyRes.parsedJson === 'object') {
            const obj = agyRes.parsedJson as { detections?: RawDetectedItem[]; items?: RawDetectedItem[] };
            if (Array.isArray(obj.detections)) {
              rawItems = obj.detections;
            } else if (Array.isArray(obj.items)) {
              rawItems = obj.items;
            }
          }

          if (rawItems.length === 0 && agyRes) {
            const match = agyRes.rawResponse.match(/\{[\s\S]*"detections"[\s\S]*\}/);
            if (match) {
              try {
                const rawObj = JSON.parse(match[0]);
                if (Array.isArray(rawObj.detections)) rawItems = rawObj.detections;
              } catch {}
            }
          }

          for (const item of rawItems) {
            const rawType = (item.asset_type || item.type || 'other').trim();
            const cleanTag = normalizeAssetTag(item.asset_tag ?? item.tag);
            const rawDesc = (item.description || item.desc || '').trim() || `${rawType}${cleanTag ? ` ${cleanTag}` : ''}`;

            const rawSymRef = item.legend_symbol_id ? String(item.legend_symbol_id).trim() : null;
            const resolvedLegendSymbolId = rawSymRef
              ? aliasToId.get(rawSymRef.toUpperCase()) ?? rawSymRef
              : null;

            let localBbox: BBox1000 = { x: 0, y: 0, width: 30, height: 30 };
            const b = item.bbox || item.box;
            if (b) {
              if (Array.isArray(b)) {
                localBbox = {
                  y: Number(b[0]) || 0,
                  x: Number(b[1]) || 0,
                  height: Number(b[2]) || 30,
                  width: Number(b[3]) || 30,
                };
              } else if (typeof b === 'object') {
                localBbox = {
                  x: Number(b.x) || 0,
                  y: Number(b.y) || 0,
                  width: Number(b.width) || 30,
                  height: Number(b.height) || 30,
                };
              }
            }

            const globalBbox = mapRegionBboxToPage(localBbox, region);

            const binding = bindDetectionToLegend(
              {
                assetTag: cleanTag,
                assetType: rawType,
                description: rawDesc,
                legendSymbolId: resolvedLegendSymbolId,
              },
              legendSymbols,
            );
            const naming = resolveCanonicalNaming(
              { assetTag: cleanTag, assetType: rawType, description: rawDesc },
              binding,
              suggestAbbreviation,
            );

            regionCandidates[rIdx].push({
              tempId: uuidv4(),
              assetTag: naming.assetTag,
              assetType: naming.assetType,
              shortType: naming.shortType,
              equipmentName: naming.equipmentName,
              legendId: naming.legendId,
              legendSymbolId: naming.legendSymbolId,
              bindMethod: binding?.matchMethod ?? null,
              equipmentClass: item.equipment_class || 'Piping Component',
              description: rawDesc,
              service: item.service || null,
              size: item.size || null,
              fromRef: item.from_ref || null,
              toRef: item.to_ref || null,
              ofOrAtRef: item.of_or_at_ref || null,
              mainEquipment: item.main_equipment || null,
              globalBbox,
              confidence: Number(item.confidence || item.conf) || 0.88,
              regionIndex: rIdx,
            });
          }
        }),
      );

      await Promise.all(regionTasks);
      if (signal?.aborted) {
        throw new AgyCancelledError();
      }
      if (fatalRegionError) {
        throw fatalRegionError;
      }
      const statusCheck = await db.query<{ status: string }>('SELECT status FROM detection_jobs WHERE id=$1', [jobId]);
      if (statusCheck.rows[0]?.status === 'CANCELLED') {
        throw new AgyCancelledError();
      }

      const pageCandidates: NormalizedCandidate[] = regionCandidates.flat();
      if (nonEmptyRegions > 0 && failedRegions >= nonEmptyRegions && pageCandidates.length === 0) {
        throw new Error(lastRegionError || `All ${nonEmptyRegions} regions failed or timed out on page ${page}`);
      }

      console.log(`[agy-runner] Page ${page}: Total raw candidates across all regions: ${pageCandidates.length}`);

      // Spatial, cross-tile & canonical alphanumeric deduplication
      // Always seed existing non-rejected DB rows (APPROVED/CONFIRMED/MANUAL from full or screenshot runs)
      // so re-detecting a page or scanning a region never re-inserts already approved/existing assets.
      const existingDuplicateRows: DuplicateRow[] = [];
      const existingRowIdSet = new Set<string>();
      for (const row of existingPageDetections) {
        if (row.bbox_x == null || row.bbox_y == null) continue;
        existingRowIdSet.add(row.id);
        existingDuplicateRows.push({
          id: row.id,
          assetTag: row.asset_tag,
          assetType: row.asset_type || 'other',
          confidence: row.confidence ?? 0.9,
          reviewStatus: 'APPROVED',
          page,
          regionIndex: -1,
          legendBound: Boolean(row.legend_symbol_id),
          bbox: {
            x: row.bbox_x,
            y: row.bbox_y,
            width: row.bbox_w ?? 25,
            height: row.bbox_h ?? 25,
          },
        });
      }

      const duplicateInputRows: DuplicateRow[] = pageCandidates.map((c) => ({
        id: c.tempId,
        assetTag: c.assetTag,
        assetType: c.assetType,
        confidence: c.confidence,
        page,
        regionIndex: c.regionIndex,
        legendBound: Boolean(c.legendSymbolId),
        bbox: {
          x: c.globalBbox.x,
          y: c.globalBbox.y,
          width: c.globalBbox.width,
          height: c.globalBbox.height,
        },
      }));

      const dupeResult = findDuplicates([...existingDuplicateRows, ...duplicateInputRows], {
        ...DEFAULT_DUPLICATE_CONFIG,
        tagIou: tuning.regions.dedupeIou,
        strongIou: Math.max(tuning.regions.dedupeIou, 0.55),
        untaggedIou: Math.max(tuning.regions.dedupeIou, 0.60),
      });

      // If any existing DB row was merged into a new candidate's group, suppress that winner too
      const protectedWinnerIds = new Set<string>();
      for (const exId of existingRowIdSet) {
        const w = dupeResult.duplicateOf.get(exId);
        if (w) protectedWinnerIds.add(w);
      }

      const uniqueCandidates = pageCandidates.filter((c) => {
        if (dupeResult.duplicateIds.has(c.tempId)) return false;
        if (protectedWinnerIds.has(c.tempId)) return false;
        const w = dupeResult.duplicateOf.get(c.tempId);
        if (w && protectedWinnerIds.has(w)) return false;
        return true;
      });
      console.log(`[agy-runner] Page ${page}: After deduplication against ${existingDuplicateRows.length} existing rows -> ${uniqueCandidates.length} unique new assets (skipped ${pageCandidates.length - uniqueCandidates.length})`);

      // Dual ingestion into detections + detection_mdo_records inside an atomic per-page DB transaction
      if (uniqueCandidates.length > 0) {
        const txClient = await db.connect();
        try {
          await txClient.query('BEGIN');
          for (const item of uniqueCandidates) {
            const detectionId = uuidv4();
            const atValue = item.ofOrAtRef || null;

            await txClient.query(
              `INSERT INTO detections (
                id, job_id, document_id, document_page_id,
                legend_id, legend_symbol_id,
                asset_tag, asset_type, equipment_class, description, service,
                size, fromref, toref, oforatref, main_equipment,
                pid_page, confidence, bbox_x, bbox_y, bbox_w, bbox_h,
                review_status, detection_status, evidence
              ) VALUES (
                $1, $2, $3, $4,
                $5, $6,
                $7, $8, $9, $10, $11,
                $12, $13, $14, $15, $16,
                $17, $18, $19, $20, $21, $22,
                'PENDING', 'DETECTED', $23
              )`,
              [
                detectionId,
                jobId,
                documentId,
                documentPageId,
                item.legendId,
                item.legendSymbolId,
                item.assetTag,
                item.assetType,
                item.equipmentClass,
                item.description,
                item.service,
                item.size,
                item.fromRef,
                item.toRef,
                item.ofOrAtRef,
                item.mainEquipment,
                page,
                Math.min(1.0, Math.max(0.1, item.confidence)),
                item.globalBbox.x,
                item.globalBbox.y,
                item.globalBbox.width,
                item.globalBbox.height,
                JSON.stringify([
                  `Detected via AGY Tiled Multi-Region Agent (Region ${item.regionIndex + 1})`,
                  ...(item.bindMethod ? [`Legend bound via ${item.bindMethod} (${item.assetType} -> ${item.shortType})`] : []),
                  ...(item.size ? [`Size/Spec: ${item.size}`] : []),
                  ...(item.fromRef ? [`From: ${item.fromRef}`] : []),
                  ...(item.toRef ? [`To: ${item.toRef}`] : []),
                ]),
              ],
            );

            const mdoId = uuidv4();
            await txClient.query(
              `INSERT INTO detection_mdo_records (
                id, document_id, detection_id,
                tag_no_proposed, equipment_type_short, equipment_name,
                description, size, from_value, to_value, of_value, at_value,
                approval_status, created_at, updated_at
              ) VALUES (
                $1, $2, $3,
                $4, $5, $6,
                $7, $8, $9, $10, $11, $12,
                'PENDING', NOW(), NOW()
              )`,
              [
                mdoId,
                documentId,
                detectionId,
                item.assetTag,
                item.shortType,
                item.equipmentName,
                item.description,
                item.size,
                item.fromRef,
                item.toRef,
                item.mainEquipment,
                atValue,
              ],
            );

            totalDetectionsCount++;
          }
          await txClient.query('COMMIT');
        } catch (txErr) {
          await txClient.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          txClient.release();
        }
      }
    }

    if (signal?.aborted) throw new AgyCancelledError();
    const finalStatusRes = await db.query<{ status: string }>('SELECT status FROM detection_jobs WHERE id=$1', [jobId]);
    if (finalStatusRes.rows[0]?.status === 'CANCELLED') {
      throw new AgyCancelledError();
    }

    await db.query(
      "UPDATE detection_jobs SET status='COMPLETED', completed_at=NOW(), progress_pct=100 WHERE id=$1 AND status <> 'CANCELLED'",
      [jobId],
    );
    console.log(`[agy-runner] Job ${jobId} completed! Total assets ingested: ${totalDetectionsCount}`);
  } catch (err: unknown) {
    if (err instanceof AgyCancelledError || signal?.aborted) {
      console.log(`[agy-runner] Job ${jobId} cancelled cleanly.`);
      await db.query(
        "UPDATE detection_jobs SET status='CANCELLED', completed_at=COALESCE(completed_at, NOW()) WHERE id=$1",
        [jobId],
      );
      return;
    }
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error(`[agy-runner] Job ${jobId} failed:`, errorMsg);
    await db.query(
      "UPDATE detection_jobs SET status='FAILED', error_detail=$1, completed_at=NOW() WHERE id=$2 AND status <> 'CANCELLED'",
      [errorMsg.slice(0, 2000), jobId],
    );
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
    clearAgyUsageCache();
    // Best-effort cleanup of temp job folders older than 7 days to prevent unbounded disk growth
    try {
      const jobsRoot = path.resolve(process.cwd(), 'storage', 'jobs');
      if (fs.existsSync(jobsRoot)) {
        const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
        for (const entry of fs.readdirSync(jobsRoot)) {
          if (entry === jobId) continue;
          const full = path.join(jobsRoot, entry);
          const st = fs.statSync(full);
          if (st.isDirectory() && st.mtimeMs < cutoff) {
            fs.rmSync(full, { recursive: true, force: true });
          }
        }
      }
    } catch {}
  }
}
