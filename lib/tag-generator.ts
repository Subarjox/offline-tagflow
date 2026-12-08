/**
 * Smart Tag Abbreviation & Project-Level Incremental Tag Allocator
 *
 * Implements:
 * 1. Standard ISA 5.1 / PIP P&ID equipment abbreviation suggestions
 * 2. Acronym heuristic generation for custom equipment names
 * 3. Pattern formatting (e.g. GTV-### or GTV-####)
 * 4. Project-level collision-free incremental tag allocation
 */

// ── Standard ISA / PIP P&ID Abbreviation Dictionary ───────────────────────
const STANDARD_PREFIX_MAP: Array<{ match: RegExp; prefix: string }> = [
  // Valves
  { match: /\bgate\s*valve\b/i, prefix: 'GTV' },
  { match: /\bball\s*valve\b/i, prefix: 'BV' },
  { match: /\bglobe\s*valve\b/i, prefix: 'GLV' },
  { match: /\bcheck\s*valve\b/i, prefix: 'CV' },
  { match: /\bcontrol\s*valve\b/i, prefix: 'FCV' },
  { match: /\bbutterfly\s*valve\b/i, prefix: 'BFV' },
  { match: /\bneedle\s*valve\b/i, prefix: 'NV' },
  { match: /\bplug\s*valve\b/i, prefix: 'PV' },
  { match: /\bdiaphragm\s*valve\b/i, prefix: 'DV' },
  { match: /\brotary\s*valve\b/i, prefix: 'RV' },
  { match: /\bsolenoid\s*valve\b/i, prefix: 'SOV' },
  { match: /\bpressure\s*(?:safety|relief)\s*valve\b|\bpsv\b/i, prefix: 'PSV' },
  { match: /\brupture\s*disk\b/i, prefix: 'RD' },
  { match: /\bvalve\b/i, prefix: 'VLV' },

  // Rotating & Static Equipment
  { match: /\bcentrifugal\s*pump\b|\bpump\b/i, prefix: 'P' },
  { match: /\bcompressor\b/i, prefix: 'C' },
  { match: /\bheat\s*exchanger\b|\bcooler\b|\bcondenser\b/i, prefix: 'E' },
  { match: /\btank\b|\bstorage\s*tank\b/i, prefix: 'TK' },
  { match: /\bvessel\b|\bdrum\b|\bcolumn\b/i, prefix: 'V' },
  { match: /\bfurnace\b|\bheater\b|\bboiler\b/i, prefix: 'H' },
  { match: /\bfilter\b|\bstrainer\b/i, prefix: 'FLT' },
  { match: /\bmotor\b/i, prefix: 'M' },
  { match: /\bfan\b|\bblower\b/i, prefix: 'B' },
  { match: /\bsight\s*glass\b/i, prefix: 'SG' },
  { match: /\bflange\b|\bnozzle\b/i, prefix: 'FLG' },
  { match: /\breducer\b/i, prefix: 'RED' },

  // Instruments & Transmitters (ISA 5.1)
  { match: /\bpressure\s*transmitter\b|\bpt\b/i, prefix: 'PT' },
  { match: /\bpressure\s*indicator\b|\bpi\b/i, prefix: 'PI' },
  { match: /\bpressure\s*controller\b|\bpc\b/i, prefix: 'PC' },
  { match: /\btemperature\s*transmitter\b|\btt\b/i, prefix: 'TT' },
  { match: /\btemperature\s*indicator\b|\bti\b/i, prefix: 'TI' },
  { match: /\btemperature\s*controller\b|\btc\b/i, prefix: 'TC' },
  { match: /\bflow\s*transmitter\b|\bft\b/i, prefix: 'FT' },
  { match: /\bflow\s*indicator\b|\bfi\b/i, prefix: 'FI' },
  { match: /\blevel\s*transmitter\b|\blt\b/i, prefix: 'LT' },
  { match: /\blevel\s*indicator\b|\bli\b/i, prefix: 'LI' },
  { match: /\blevel\s*gauge\b|\blg\b/i, prefix: 'LG' },
  { match: /\binstrument\b/i, prefix: 'INST' },
];

/**
 * Suggests an industrial standard abbreviation / prefix for an asset type or symbol name.
 * If not in the standard map, creates an acronym heuristic from capitalized words.
 */
export function suggestAbbreviation(assetType: string, symbolName?: string | null): string {
  const combined = `${symbolName ?? ''} ${assetType ?? ''}`.trim();

  // 1. Check standard map
  for (const entry of STANDARD_PREFIX_MAP) {
    if (entry.match.test(combined)) {
      return entry.prefix;
    }
  }

  // 2. Acronym heuristic for custom equipment
  const words = assetType
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => {
      const lower = w.toLowerCase();
      return (
        w.length > 0 &&
        !['and', 'or', 'of', 'with', 'the', 'a', 'in', 'on', 'type', 'symbol'].includes(lower)
      );
    });

  if (words.length >= 2) {
    // E.g. "High Pressure Separator" -> "HPS"
    return words.map((w) => w[0].toUpperCase()).join('').slice(0, 5);
  }

  if (words.length === 1 && words[0].length > 0) {
    const single = words[0].toUpperCase();
    return single.length <= 4 ? single : single.slice(0, 3);
  }

  return 'EQ';
}

/**
 * Format prefix into a standard tag pattern (e.g. GTV, 3 -> GTV-###).
 */
export function formatTagPattern(prefix: string, digits = 3): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'EQ';
  const hashes = '#'.repeat(Math.max(1, digits));
  return `${cleanPrefix}-${hashes}`;
}

export interface ParsedTagPattern {
  prefix: string;
  digits: number;
  delimiter: string;
  beforeSeq: string;
  afterSeq: string;
}

export interface DetectedTagStyleContext {
  field?: string | null;
  unit?: string | null;
  area?: string | null;
  digits?: number;
  delimiter?: string;
  suffix?: string;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Infers naming conventions (field/unit prefix, separator, sequence digit width,
 * replacement suffix like `/00`) from tags already detected on a P&ID / project.
 */
export function inferTagStyleFromDetectedTags(
  existingTags: Iterable<string>
): DetectedTagStyleContext {
  const fieldCounts = new Map<string, number>();
  const digitCounts = new Map<number, number>();
  const suffixCounts = new Map<string, number>();
  const delimCounts = new Map<string, number>();

  for (const raw of existingTags) {
    if (!raw || typeof raw !== 'string') continue;
    const tag = raw.trim().toUpperCase();
    if (!tag) continue;

    // Detect replacement suffix like /00, /01
    let core = tag;
    const slashMatch = tag.match(/(\/\d{1,3})$/);
    if (slashMatch) {
      suffixCounts.set(slashMatch[1], (suffixCounts.get(slashMatch[1]) ?? 0) + 1);
      core = tag.slice(0, -slashMatch[1].length);
    } else {
      suffixCounts.set('', (suffixCounts.get('') ?? 0) + 1);
    }

    // Analyze delimited segments, e.g. PBM-PT-0001 or 10-GTV-001 or 30756-PT-1020A
    const delimMatch = core.match(/[-_]/);
    if (delimMatch) {
      delimCounts.set(delimMatch[0], (delimCounts.get(delimMatch[0]) ?? 0) + 1);
    }
    const parts = core.split(/[-_]/).filter(Boolean);
    if (parts.length >= 3 && /^[A-Z0-9]{1,8}$/.test(parts[0]) && /\d+$/.test(parts[parts.length - 1])) {
      fieldCounts.set(parts[0], (fieldCounts.get(parts[0]) ?? 0) + 1);
    }

    const numMatch = core.match(/(\d+)[A-Z]?$/);
    if (numMatch && numMatch[1].length >= 2 && numMatch[1].length <= 6) {
      const len = numMatch[1].length;
      digitCounts.set(len, (digitCounts.get(len) ?? 0) + 1);
    }
  }

  let topField: string | null = null;
  let topFieldCount = 0;
  let totalFieldCandidates = 0;
  for (const [k, c] of fieldCounts.entries()) {
    totalFieldCandidates += c;
    if (c > topFieldCount) {
      topFieldCount = c;
      topField = k;
    }
  }
  // Only adopt inferred field if clearly present (at least 2 matching tags or >50% of multi-segment tags)
  if (topField && topFieldCount < 2 && topFieldCount <= totalFieldCandidates / 2) {
    topField = null;
  }

  let topDigits: number | undefined;
  let topDigitsCount = 0;
  for (const [len, c] of digitCounts.entries()) {
    if (c > topDigitsCount) {
      topDigitsCount = c;
      topDigits = len;
    }
  }

  let topSuffix = '';
  let topSuffixCount = 0;
  for (const [suf, c] of suffixCounts.entries()) {
    if (c > topSuffixCount) {
      topSuffixCount = c;
      topSuffix = suf;
    }
  }

  let topDelim = '-';
  let topDelimCount = 0;
  for (const [del, c] of delimCounts.entries()) {
    if (c > topDelimCount) {
      topDelimCount = c;
      topDelim = del;
    }
  }

  return {
    field: topField,
    unit: topField,
    area: topField,
    digits: topDigits,
    delimiter: topDelim,
    suffix: topSuffix,
  };
}

/**
 * Resolves dynamic placeholders like `{FIELD}`, `{UNIT}`, `{AREA}` inside a template.
 * If no value is known for a placeholder, cleanly strips the placeholder and one adjacent delimiter.
 */
export function resolvePatternPlaceholders(
  pattern: string,
  context?: DetectedTagStyleContext
): string {
  let out = pattern.trim().toUpperCase();
  const placeholderMap: Record<string, string | null | undefined> = {
    FIELD: context?.field,
    UNIT: context?.unit ?? context?.field,
    AREA: context?.area ?? context?.field,
    PLANT: context?.field,
    TRAIN: context?.unit ?? context?.field,
  };

  out = out.replace(/\{([A-Z0-9_]+)\}/g, (_match, key: string) => {
    const val = placeholderMap[key];
    return val && val.trim() ? val.trim().toUpperCase() : '__UNRESOLVED_PLACEHOLDER__';
  });

  // Cleanly remove unresolved placeholder + adjacent separator so `{FIELD}-VLV-####/00` -> `VLV-####/00`
  out = out
    .replace(/__UNRESOLVED_PLACEHOLDER__[-_\/]/g, '')
    .replace(/[-_\/]__UNRESOLVED_PLACEHOLDER__/g, '')
    .replace(/__UNRESOLVED_PLACEHOLDER__/g, '');

  return out;
}

/**
 * Extracts template segments from simple ("GTV-###", "P###") or corporate multi-segment
 * patterns ("{FIELD}-VLV-####/00", "10-GTV-###", "PBM-P-0001/00").
 */
export function extractPrefixAndDigitsFromPattern(
  pattern: string,
  defaultDigits = 3,
  context?: DetectedTagStyleContext
): ParsedTagPattern {
  const resolved = resolvePatternPlaceholders(pattern, context);

  // Locate explicit wildcard counter block (#+ or \*+), e.g. PBM-VLV-####/00
  const seqMatch = resolved.match(/([\#\*]+)/);
  if (seqMatch && seqMatch.index !== undefined) {
    const beforeSeq = resolved.slice(0, seqMatch.index);
    const afterSeq = resolved.slice(seqMatch.index + seqMatch[1].length);
    const digitsCount = seqMatch[1].length;
    const delimMatch = beforeSeq.match(/([-_])$/);
    const delimiter = delimMatch ? delimMatch[1] : '';
    const prefix = beforeSeq.replace(/[-_]+$/, '') || 'EQ';
    return {
      prefix,
      digits: digitsCount,
      delimiter,
      beforeSeq,
      afterSeq,
    };
  }

  // Fallback: pattern has literal sample digits before optional suffix, e.g. "PBM-VLV-0001/00" or "GTV-001"
  const sampleMatch = resolved.match(/^(.*?)(\d{2,6})([A-Z]?(?:\/\d{1,3})?)$/);
  if (sampleMatch && sampleMatch[1].replace(/[-_]/g, '').length > 0) {
    const beforeSeq = sampleMatch[1];
    const digitsCount = sampleMatch[2].length;
    const afterSeq = sampleMatch[3] || '';
    const delimMatch = beforeSeq.match(/([-_])$/);
    const delimiter = delimMatch ? delimMatch[1] : '';
    const prefix = beforeSeq.replace(/[-_]+$/, '') || 'EQ';
    return {
      prefix,
      digits: digitsCount,
      delimiter,
      beforeSeq,
      afterSeq,
    };
  }

  // Prefix-only pattern like "PSV" or "P-"
  const clean = resolved.replace(/[^A-Z0-9\-_]/g, '') || 'EQ';
  const hasTrailingDelim = /[-_]$/.test(clean);
  const delimiter = hasTrailingDelim ? clean.slice(-1) : (context?.delimiter ?? '-');
  const beforeSeq = hasTrailingDelim ? clean : `${clean}${delimiter}`;
  const prefix = clean.replace(/[-_]+$/, '') || 'EQ';
  return {
    prefix,
    digits: context?.digits ?? defaultDigits,
    delimiter,
    beforeSeq,
    afterSeq: context?.suffix ?? '',
  };
}

/**
 * Allocates the next collision-free incremental tag matching an arbitrary resolved template.
 */
export function allocateNextTagFromTemplate(
  parsed: ParsedTagPattern,
  existingProjectTags: Set<string> | string[]
): string {
  const tagSet = existingProjectTags instanceof Set
    ? new Set(Array.from(existingProjectTags, (t) => t.trim().toUpperCase()))
    : new Set(existingProjectTags.map((t) => String(t || '').trim().toUpperCase()).filter(Boolean));

  const seqRegex = new RegExp(
    `^${escapeRegExp(parsed.beforeSeq)}(\\d+)${escapeRegExp(parsed.afterSeq)}$`,
    'i'
  );

  let maxNum = 0;
  for (const tag of tagSet) {
    if (!tag) continue;
    const m = tag.match(seqRegex);
    if (m && m[1]) {
      const num = parseInt(m[1], 10);
      if (Number.isFinite(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }

  let nextNum = maxNum + 1;
  let candidateTag = `${parsed.beforeSeq}${String(nextNum).padStart(parsed.digits, '0')}${parsed.afterSeq}`;

  while (tagSet.has(candidateTag.toUpperCase())) {
    nextNum++;
    candidateTag = `${parsed.beforeSeq}${String(nextNum).padStart(parsed.digits, '0')}${parsed.afterSeq}`;
  }

  return candidateTag;
}

/**
 * Allocates the next collision-free incremental tag for a project.
 *
 * Scans all existing tags in the project matching `${prefix}[-_]?(\d+)`.
 * Finds the highest number, and increments it by 1, formatted with padding digits.
 */
export function allocateNextProjectTag(
  prefix: string,
  existingProjectTags: Set<string> | string[],
  digits = 3,
): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9\-_]/g, '').toUpperCase() || 'EQ';
  const tagSet = existingProjectTags instanceof Set
    ? existingProjectTags
    : new Set(existingProjectTags);

  // Regex matching existing tags for this prefix, e.g. GTV-001 or GTV001 or PBM-VLV-0001
  const prefixRegex = new RegExp(`^${escapeRegExp(cleanPrefix)}[-_]?(\\d+)$`, 'i');

  let maxNum = 0;
  for (const tag of tagSet) {
    if (!tag || typeof tag !== 'string') continue;
    const m = tag.trim().match(prefixRegex);
    if (m && m[1]) {
      const num = parseInt(m[1], 10);
      if (Number.isFinite(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }

  let nextNum = maxNum + 1;
  let candidateTag = `${cleanPrefix}-${String(nextNum).padStart(digits, '0')}`;

  while (tagSet.has(candidateTag.toUpperCase())) {
    nextNum++;
    candidateTag = `${cleanPrefix}-${String(nextNum).padStart(digits, '0')}`;
  }

  return candidateTag;
}

export interface AutoTaggableDetection {
  assetTag: string | null;
  assetType: string;
  legendSymbol?: string | null;
  evidence: string[];
  detEvidence?: Record<string, unknown> | null;
}

export interface LegendSymbolTagPatternRef {
  id?: string;
  asset_type: string;
  symbol_name?: string | null;
  tag_pattern?: string | null;
}

export interface AutoTagOptions {
  existingProjectTags: Set<string>;
  legendSymbols?: LegendSymbolTagPatternRef[];
  defaultDigits?: number;
  allowGeneratedTags?: boolean;
  styleContextOverride?: DetectedTagStyleContext;
}

/**
 * Loads all currently allocated asset tags for a project to ensure collision-free tag allocation.
 * Optionally excludes specific detection IDs (e.g. when regenerating tags on a document).
 */
export async function loadProjectExistingTags(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string | null | undefined,
  excludeDetectionIds?: string[],
): Promise<Set<string>> {
  const set = new Set<string>();
  if (!projectId) return set;

  try {
    const hasExclusions = Array.isArray(excludeDetectionIds) && excludeDetectionIds.length > 0;
    const res = await db.query(
      `SELECT DISTINCT UPPER(TRIM(d.asset_tag)) AS tag
       FROM detections d
       JOIN documents doc ON doc.id = d.document_id
       WHERE doc.project_id = $1
         AND d.asset_tag IS NOT NULL
         AND TRIM(d.asset_tag) != ''
         ${hasExclusions ? 'AND NOT (d.id = ANY($2::uuid[]))' : ''}`,
      hasExclusions ? [projectId, excludeDetectionIds] : [projectId],
    );
    for (const row of res.rows) {
      if (typeof row.tag === 'string' && row.tag.length > 0) {
        set.add(row.tag);
      }
    }
  } catch (err) {
    console.warn(`[AutoTag] Failed to query existing project tags for project ${projectId}:`, err);
  }

  return set;
}

/**
 * Applies project-level unique incremental auto-tagging to detections that do not have an OCR tag.
 *
 * 1. Infers dominant company/P&ID naming style (field/unit prefix, digits, `/00` suffix) from existing detected tags.
 * 2. Honors symbol-level `tag_pattern` configured in the Legend (including dynamic `{FIELD}` placeholders & suffixes).
 * 3. Falls back to ISA/PIP abbreviation merged with inferred P&ID naming style when no pattern is configured.
 * 4. Enforces collision-free uniqueness across the project and records [Auto-Tag] evidence.
 */
export function applyProjectAutoTagging<T extends AutoTaggableDetection>(
  detections: T[],
  options: AutoTagOptions,
): { generatedCount: number; inferredContext: DetectedTagStyleContext } {
  const {
    existingProjectTags,
    legendSymbols = [],
    defaultDigits = 3,
    allowGeneratedTags = true,
    styleContextOverride,
  } = options;
  let generatedCount = 0;

  // Step 1: Pre-register any non-empty detected tags in this batch into the set
  // to prevent collision if an OCR tag matches the prefix in this batch.
  for (const det of detections) {
    if (det.assetTag && det.assetTag.trim().length > 0) {
      existingProjectTags.add(det.assetTag.trim().toUpperCase());
    }
  }

  const baseInferred = inferTagStyleFromDetectedTags(existingProjectTags);
  const inferredContext: DetectedTagStyleContext = {
    ...baseInferred,
    ...styleContextOverride,
    field: styleContextOverride?.field ?? baseInferred.field,
    unit: styleContextOverride?.unit ?? baseInferred.unit,
    area: styleContextOverride?.area ?? baseInferred.area,
  };

  if (!allowGeneratedTags) return { generatedCount: 0, inferredContext };

  // Step 2: For any item missing a tag, allocate next incremental tag
  for (const det of detections) {
    if (det.assetTag && det.assetTag.trim().length > 0) {
      continue;
    }

    // Resolve matching legend symbol (prefer exact legendSymbol ID match first)
    let pattern: string | null = null;
    if (legendSymbols.length > 0) {
      const symIdMatched = det.legendSymbol
        ? legendSymbols.find(
            (s) =>
              s.id === det.legendSymbol ||
              s.symbol_name === det.legendSymbol ||
              s.asset_type === det.legendSymbol
          )
        : undefined;
      const typeMatched =
        symIdMatched ??
        legendSymbols.find(
          (s) =>
            (s.symbol_name && s.symbol_name.toLowerCase() === det.assetType.toLowerCase()) ||
            s.asset_type.toLowerCase() === det.assetType.toLowerCase()
        );
      if (typeMatched?.tag_pattern) {
        pattern = typeMatched.tag_pattern;
      }
    }

    let parsed: ParsedTagPattern;
    if (pattern) {
      parsed = extractPrefixAndDigitsFromPattern(pattern, defaultDigits, inferredContext);
    } else {
      const baseCode = suggestAbbreviation(det.assetType, det.legendSymbol);
      const delim = inferredContext.delimiter ?? '-';
      const leadField = inferredContext.field ? `${inferredContext.field}${delim}` : '';
      const beforeSeq = `${leadField}${baseCode}${delim}`;
      parsed = {
        prefix: `${leadField}${baseCode}`.replace(/[-_]+$/, ''),
        digits: inferredContext.digits ?? defaultDigits,
        delimiter: delim,
        beforeSeq,
        afterSeq: inferredContext.suffix ?? '',
      };
    }

    const allocatedTag = allocateNextTagFromTemplate(parsed, existingProjectTags);
    existingProjectTags.add(allocatedTag.toUpperCase());

    det.assetTag = allocatedTag;
    if (!Array.isArray(det.evidence)) {
      det.evidence = [];
    }
    det.evidence.push(`[Auto-Tag] Generated unique project tag ${allocatedTag} (${parsed.prefix})`);

    if (det.detEvidence && typeof det.detEvidence === 'object') {
      det.detEvidence.autoGeneratedTag = true;
      det.detEvidence.allocatedPrefix = parsed.prefix;
    }

    generatedCount++;
  }

  return { generatedCount, inferredContext };
}

