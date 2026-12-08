import fs from 'fs';
import os from 'os';
import path from 'path';
import { getAiConfig, getActiveModelName } from '@/lib/ai-config';
import { runVisionTask, VisionFatalError } from '@/lib/ai-providers';
import { AgyFatalError } from '@/lib/antigravity-headless-client';
import { validateTagPattern } from '@/lib/legend-schemas';

export interface LegendSymbolInputRef {
  id: string;
  asset_type: string;
  symbol_name: string | null;
  tag_pattern: string | null;
}

export interface CorporateRuleExtractionSummary {
  standardName: string;
  equipmentTagTemplate: string;
  exampleTags: string[];
  hasFieldPlaceholder: boolean;
  notes: string | null;
  scannedPagesAnalyzed: number;
  textPagesAnalyzed: number;
  warnings: string[];
}

export interface ExtractedSymbolTagMapping {
  symbolId: string;
  assetType: string;
  symbolName: string | null;
  matchedCode: string | null;
  tagPattern: string;
  reason: string | null;
}

export interface ExtractCorporateTagRulesResult {
  summary: CorporateRuleExtractionSummary;
  mappings: ExtractedSymbolTagMapping[];
}

interface PdfPageTextEntry {
  pageNumber: number; // 1-based
  text: string;
  score: number;
  isScan: boolean;
}

const KEYWORD_WEIGHTS: Array<{ re: RegExp; weight: number }> = [
  { re: /\btag\s*(?:number|no|pattern|format|aset|equipment|fl)?\b/gi, weight: 4 },
  { re: /\bpengkodean\b|\bpenamaan\b|\bpenomoran\b|\bcoding\b|\bnaming\b/gi, weight: 5 },
  { re: /\bequipment\s*tag\b|\bfunc\s*loc\b|\bfloc\b|\bfl\s*tag\b/gi, weight: 5 },
  { re: /\bkode\s*(?:objek|object|field|alat|unit|equipment)\b/gi, weight: 5 },
  { re: /\bobject\s*(?:code|number|type)\b/gi, weight: 4 },
  { re: /\btabel\s*\d+|\blampiran\s*\d+/gi, weight: 3 },
  { re: /\b(?:instrument|rotating|electrical|valve|pump|vessel|tank|piping|stationary)\b/gi, weight: 2 },
  { re: /\/00\b|\b###+\b|\bXXXX\b/gi, weight: 4 },
];

const SCAN_ANCHOR_RE = /\b(lampiran|appendix|kode|code|object|tag|equipment|symbol|daftar|table|tabel)\b/i;

function scorePageText(text: string): number {
  let score = 0;
  for (const { re, weight } of KEYWORD_WEIGHTS) {
    const matches = text.match(re);
    if (matches) {
      score += Math.min(matches.length, 4) * weight;
    }
  }
  return score;
}

/**
 * Splits PDF pages into relevant digital text pages vs relevant scanned-image pages
 * (like Appendix/Lampiran code tables with 0 selectable text chars).
 */
async function triagePdfPages(pdfBuffer: Buffer): Promise<{
  totalPages: number;
  selectedTextPages: PdfPageTextEntry[];
  selectedScanPages: number[];
}> {
  const mupdf = await import('mupdf' as string);
  const doc = mupdf.Document.openDocument(pdfBuffer, 'application/pdf');
  const totalPages = doc.countPages();

  const allPages: PdfPageTextEntry[] = [];
  for (let i = 0; i < totalPages; i++) {
    const page = doc.loadPage(i);
    const text = page.toStructuredText('preserve-whitespace').asText().trim();
    const isScan = text.length < 60;
    const score = isScan ? 0 : scorePageText(text);
    allPages.push({ pageNumber: i + 1, text, score, isScan });
  }

  // Pick top relevant digital text pages (always include page 1-3 TOC/overview if compact, then highest scoring)
  const textCandidates = allPages
    .filter((p) => !p.isScan && (p.score >= 4 || p.pageNumber <= 3))
    .sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber)
    .slice(0, 14)
    .sort((a, b) => a.pageNumber - b.pageNumber);

  // Pick scanned pages: prioritize scanned pages immediately following a code/appendix anchor page,
  // or contiguous blocks of scanned pages when PDF is mostly scanned.
  const scanIndices = new Set<number>();
  const allScanPages = allPages.filter((p) => p.isScan);
  if (allScanPages.length > 0) {
    let inRelevantAppendix = false;
    for (let i = 0; i < allPages.length; i++) {
      const entry = allPages[i];
      if (!entry.isScan) {
        inRelevantAppendix = SCAN_ANCHOR_RE.test(entry.text);
      } else if (inRelevantAppendix) {
        scanIndices.add(entry.pageNumber);
      }
    }

    if (scanIndices.size === 0) {
      // Fallback: if no explicit anchor page before scans (e.g. purely scanned PDF), take up to 12 scanned pages
      for (const s of allScanPages.slice(0, 12)) {
        scanIndices.add(s.pageNumber);
      }
    }
  }

  const selectedScanPages = Array.from(scanIndices).sort((a, b) => a - b).slice(0, 16);
  return {
    totalPages,
    selectedTextPages: textCandidates,
    selectedScanPages,
  };
}

async function renderScanPagesToTempPngs(
  pdfBuffer: Buffer,
  pageNumbers: number[],
  tempDir: string
): Promise<Array<{ pageNumber: number; filePath: string }>> {
  const mupdf = await import('mupdf' as string);
  const { Document, Matrix, ColorSpace } = mupdf;
  const doc = Document.openDocument(pdfBuffer, 'application/pdf');
  const mat = Matrix.scale(1.6, 1.6);
  const out: Array<{ pageNumber: number; filePath: string }> = [];

  for (const pageNum of pageNumbers) {
    const page = doc.loadPage(pageNum - 1);
    const pix = page.toPixmap(mat, ColorSpace.DeviceRGB, false);
    const pngBuf = Buffer.from(pix.asPNG());
    const filePath = path.join(
      tempDir,
      `tagrule-p${pageNum}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`
    );
    fs.writeFileSync(filePath, pngBuf);
    out.push({ pageNumber: pageNum, filePath });
  }
  return out;
}

function parseJsonSafe(raw: string, parsed: unknown): Record<string, unknown> | null {
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const obj = JSON.parse(cleaned);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      return obj as Record<string, unknown>;
    }
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const obj = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          return obj as Record<string, unknown>;
        }
      } catch {
        // ignore unparseable JSON
      }
    }
  }
  return null;
}

/**
 * Extracts dynamic corporate P&ID/Equipment tag naming rules and object codes
 * from an uploaded PDF procedure (handling both digital text pages and scanned
 * appendix tables), then maps them onto a Legend's symbols.
 */
export async function extractCorporateTagRulesForLegend(params: {
  pdfBuffer: Buffer;
  filename: string;
  legendName: string;
  symbols: LegendSymbolInputRef[];
}): Promise<ExtractCorporateTagRulesResult> {
  const { pdfBuffer, filename, legendName, symbols } = params;
  const aiCfg = await getAiConfig();
  const activeModel = getActiveModelName(aiCfg);
  const warnings: string[] = [];

  const { totalPages, selectedTextPages, selectedScanPages } = await triagePdfPages(pdfBuffer);

  // ── Stage 1: Analyze text pages for overall corporate tag template + inline codes ──
  let standardName = filename.replace(/\.pdf$/i, '');
  let equipmentTagTemplate = '{CODE}-###';
  let exampleTags: string[] = [];
  let ruleNotes: string | null = null;
  const codeDictionary: Array<{ equipmentName: string; objectCode: string; funcLocCode?: string }> = [];

  if (selectedTextPages.length > 0) {
    const textDigest = selectedTextPages
      .map((p) => `--- PAGE ${p.pageNumber} ---\n${p.text.slice(0, 3200)}`)
      .join('\n\n');

    const textSchema = `{
  "standardName": "Official standard/document title & number",
  "equipmentTagTemplate": "Dynamic pattern template for individual equipment/P&ID asset tags, e.g. '{FIELD}-{CODE}-####/00' or '{UNIT}-{CODE}-###' or '{CODE}-###'. Keep {CODE} as equipment code slot, #### or ### for sequence digits, and literal {FIELD}/{UNIT}/{AREA} ONLY if the document explicitly requires a variable location/field prefix segment!",
  "exampleTags": ["PBM-DEG-0001/00", "RMB-PSV-0005/00"],
  "notes": "Brief 1-2 sentence summary of the equipment tag format and any special loop/replacement rules",
  "codeMappings": [
    { "equipmentName": "Pump", "objectCode": "P", "funcLocCode": "P" }
  ]
}`;

    const textPrompt = `You are an oil & gas / industrial engineering data standards expert.
Analyze the following excerpts from the company standard PDF "${filename}" (${totalPages} pages total) and extract the official naming rules for INDIVIDUAL EQUIPMENT / P&ID ASSET TAGS (not just higher-level plant folders).

CRITICAL RULES:
1. Be 100% faithful to THIS document — DO NOT invent prefixes or suffixes not written in the document.
2. Express the individual equipment tag pattern using:
   - {CODE} for the equipment/instrument/valve type code (e.g. VLV, GTV, P, PSV, PT, FT, V, T)
   - ### or #### matching the exact number of sequence digits specified in the document (e.g. #### for 4 digits, ### for 3 digits)
   - Variable prefix placeholders ONLY if the document explicitly defines one, e.g. {FIELD}-, {UNIT}-, or {AREA}- (if the document has NO field/unit prefix, do NOT add {FIELD}!)
   - Replacement/edition suffix ONLY if the document explicitly specifies one, e.g. /00 (if none, do NOT add /00!)
3. Extract any equipment-to-code mappings visible in these text pages into "codeMappings".

Excerpts:
${textDigest}

Return ONLY valid JSON matching this schema (no markdown fences):
${textSchema}`;

    const res = await runVisionTask({
      agyPrompt: `${textPrompt}\n\nReturn compact valid JSON directly in your response.`,
      apiPrompt: textPrompt,
      imagePaths: [],
      aiConfig: aiCfg,
      model: activeModel,
      timeoutMs: 180_000,
      logLabel: 'corp-tag-rules-text',
    });

    const parsed = parseJsonSafe(res.rawResponse, res.parsedJson);
    if (parsed) {
      if (typeof parsed.standardName === 'string' && parsed.standardName.trim()) {
        standardName = parsed.standardName.trim();
      }
      if (typeof parsed.equipmentTagTemplate === 'string' && parsed.equipmentTagTemplate.trim()) {
        equipmentTagTemplate = parsed.equipmentTagTemplate.trim().toUpperCase();
      }
      if (Array.isArray(parsed.exampleTags)) {
        exampleTags = parsed.exampleTags.map((x) => String(x).trim()).filter(Boolean).slice(0, 8);
      }
      if (typeof parsed.notes === 'string' && parsed.notes.trim()) {
        ruleNotes = parsed.notes.trim();
      }
      if (Array.isArray(parsed.codeMappings)) {
        for (const item of parsed.codeMappings) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const eqName = String(obj.equipmentName || '').trim();
          const objCode = String(obj.objectCode || '').trim().toUpperCase();
          const flCode = obj.funcLocCode ? String(obj.funcLocCode).trim().toUpperCase() : undefined;
          if (eqName && objCode) {
            codeDictionary.push({ equipmentName: eqName, objectCode: objCode, funcLocCode: flCode });
          }
        }
      }
    }
  }

  // ── Stage 2: Analyze scanned-image pages (e.g. Appendix / Lampiran code tables) ──
  let scannedPagesAnalyzed = 0;
  if (selectedScanPages.length > 0) {
    const tempDir = path.join(os.tmpdir(), 'tagflow-tag-rules');
    fs.mkdirSync(tempDir, { recursive: true });
    let rendered: Array<{ pageNumber: number; filePath: string }> = [];

    try {
      rendered = await renderScanPagesToTempPngs(pdfBuffer, selectedScanPages, tempDir);
      const BATCH_SIZE = 4;

      for (let i = 0; i < rendered.length; i += BATCH_SIZE) {
        const batch = rendered.slice(i, i + BATCH_SIZE);
        const batchPaths = batch.map((b) => b.filePath);
        const batchNums = batch.map((b) => b.pageNumber).join(', ');

        const scanPromptCore = `These are scanned pages (pages ${batchNums}) from company standard PDF "${filename}".
Extract EVERY equipment / valve / piping / instrument / electrical item and its code from the tables shown in these images.
Also note if these scanned pages reveal an overall tag format template (set "equipmentTagTemplate" only if clearly shown in these images, otherwise null).

Return ONLY valid JSON:
{
  "equipmentTagTemplate": null,
  "codeMappings": [
    { "equipmentName": "Valve", "objectCode": "VLV", "funcLocCode": "VLV" }
  ]
}`;

        const agyScanPrompt = `Use your read_file tool to inspect these scanned document page images:
${batchPaths.map((p) => `- "${p.replace(/\\/g, '/')}"`).join('\n')}

${scanPromptCore}`;

        try {
          const scanRes = await runVisionTask({
            agyPrompt: agyScanPrompt,
            apiPrompt: scanPromptCore,
            imagePaths: batchPaths,
            aiConfig: aiCfg,
            model: activeModel,
            timeoutMs: 240_000,
            logLabel: `corp-tag-rules-scan-${i}`,
          });

          scannedPagesAnalyzed += batch.length;
          const scanParsed = parseJsonSafe(scanRes.rawResponse, scanRes.parsedJson);
          if (scanParsed) {
            if (
              selectedTextPages.length === 0 &&
              typeof scanParsed.equipmentTagTemplate === 'string' &&
              scanParsed.equipmentTagTemplate.trim()
            ) {
              equipmentTagTemplate = scanParsed.equipmentTagTemplate.trim().toUpperCase();
            }
            if (Array.isArray(scanParsed.codeMappings)) {
              for (const item of scanParsed.codeMappings) {
                if (!item || typeof item !== 'object') continue;
                const obj = item as Record<string, unknown>;
                const eqName = String(obj.equipmentName || '').trim();
                const objCode = String(obj.objectCode || '').trim().toUpperCase();
                const flCode = obj.funcLocCode ? String(obj.funcLocCode).trim().toUpperCase() : undefined;
                if (eqName && objCode) {
                  codeDictionary.push({ equipmentName: eqName, objectCode: objCode, funcLocCode: flCode });
                }
              }
            }
          }
        } catch (scanErr) {
          const msg = scanErr instanceof Error ? scanErr.message : String(scanErr);
          if (scanErr instanceof VisionFatalError || scanErr instanceof AgyFatalError) {
            warnings.push(`Halaman scan (hal. ${batchNums}) gagal dibaca Vision AI: ${msg}`);
            break;
          }
          warnings.push(`Sebagian halaman scan (hal. ${batchNums}) dilewati: ${msg}`);
        }
      }
    } finally {
      for (const item of rendered) {
        try {
          if (fs.existsSync(item.filePath)) fs.unlinkSync(item.filePath);
        } catch {}
      }
    }
  }

  // ── Stage 3: Map extracted rules + dictionary onto THIS Legend's symbols ──
  const dictText =
    codeDictionary.length > 0
      ? codeDictionary
          .slice(0, 350)
          .map(
            (c) =>
              `- ${c.equipmentName}: EquipmentCode=${c.objectCode}${c.funcLocCode ? ` (FuncLoc=${c.funcLocCode})` : ''}`
          )
          .join('\n')
      : '(No explicit object code table extracted; infer codes strictly from the document rules and standard engineering abbreviations.)';

  const symbolListText = symbols
    .map(
      (s, idx) =>
        `${idx + 1}. id="${s.id}" | asset_type="${s.asset_type}" | symbol_name="${s.symbol_name || '-'}"`
    )
    .join('\n');

  const mappingPrompt = `Map the extracted company tag naming standard onto EVERY symbol in Legend "${legendName}".

COMPANY STANDARD EXTRACTED FROM "${filename}":
- Standard Name: ${standardName}
- Equipment Tag Template: ${equipmentTagTemplate}
- Examples: ${exampleTags.join(', ') || 'none'}
- Notes: ${ruleNotes || 'none'}

EXTRACTED EQUIPMENT / OBJECT CODE DICTIONARY:
${dictText}

LEGEND SYMBOLS TO MAP (${symbols.length} symbols):
${symbolListText}

INSTRUCTIONS:
1. Return one mapping entry for EVERY symbol above, preserving exact "symbolId".
2. Follow "Equipment Tag Template" (${equipmentTagTemplate}) dynamically!
   - Replace "{CODE}" with the best matching "EquipmentCode" from the extracted dictionary (or best standard abbreviation if a symbol has no exact row in the dictionary).
   - Keep variable location prefixes like "{FIELD}", "{UNIT}", or "{AREA}" ONLY if they appear in "Equipment Tag Template" — DO NOT add "{FIELD}" or "/00" unless "Equipment Tag Template" contains them!
   - Keep sequence placeholder ("###" or "####") and any suffix (like "/00") matching "Equipment Tag Template".
3. Never return regex syntax like "|", "^", "$", "(", ")". Only clean tag patterns like "GTV-###", "P-###", "{FIELD}-VLV-####/00", or "10-PT-####".

Return ONLY valid JSON:
{
  "mappings": [
    {
      "symbolId": "<exact id>",
      "matchedCode": "VLV",
      "tagPattern": "{FIELD}-VLV-####/00",
      "reason": "Matched Valve -> VLV in corporate appendix"
    }
  ]
}`;

  const mapRes = await runVisionTask({
    agyPrompt: `${mappingPrompt}\n\nReturn compact valid JSON directly in your response.`,
    apiPrompt: mappingPrompt,
    imagePaths: [],
    aiConfig: aiCfg,
    model: activeModel,
    timeoutMs: 180_000,
    logLabel: 'corp-tag-rules-map',
  });

  const mapParsed = parseJsonSafe(mapRes.rawResponse, mapRes.parsedJson);
  const rawMappings = Array.isArray(mapParsed?.mappings) ? mapParsed.mappings : [];
  const bySymbolId = new Map<string, Record<string, unknown>>();
  for (const item of rawMappings) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const sid = String(rec.symbolId || '').trim();
    if (sid) bySymbolId.set(sid, rec);
  }

  const mappings: ExtractedSymbolTagMapping[] = [];
  for (const sym of symbols) {
    const rec = bySymbolId.get(sym.id);
    const rawPattern = rec?.tagPattern ? String(rec.tagPattern).trim().toUpperCase() : '';
    if (!rawPattern) continue;
    if (validateTagPattern(rawPattern) !== null) {
      warnings.push(`Pola tidak valid dilewati untuk "${sym.symbol_name || sym.asset_type}": ${rawPattern}`);
      continue;
    }
    mappings.push({
      symbolId: sym.id,
      assetType: sym.asset_type,
      symbolName: sym.symbol_name,
      matchedCode: rec?.matchedCode ? String(rec.matchedCode).trim().toUpperCase() : null,
      tagPattern: rawPattern,
      reason: rec?.reason ? String(rec.reason).trim() : null,
    });
  }

  return {
    summary: {
      standardName,
      equipmentTagTemplate,
      exampleTags,
      hasFieldPlaceholder: /\{[A-Z0-9_]+\}/.test(equipmentTagTemplate),
      notes: ruleNotes,
      scannedPagesAnalyzed,
      textPagesAnalyzed: selectedTextPages.length,
      warnings,
    },
    mappings,
  };
}
