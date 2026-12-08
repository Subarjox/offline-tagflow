import { z } from "zod";

// Validates legend symbol payload; malformed data rejected before DB write.
export const LegendSymbolSchema = z.object({
  asset_type: z.string().min(1, "Asset type required").max(120),
  symbol_name: z.string().max(120).nullable().optional().default(null),
  tag_pattern: z.string().max(60).nullable().optional().default(null),
  description: z.string().max(2000).nullable().optional().default(null),
  aliases: z.array(z.string().max(80)).max(30).optional().default([]),
  status: z.enum(["ACTIVE", "DRAFT", "REJECTED"]).optional().default("ACTIVE"),
  bbox_x: z.number().int().nullable().optional().default(null),
  bbox_y: z.number().int().nullable().optional().default(null),
  bbox_w: z.number().int().nullable().optional().default(null),
  bbox_h: z.number().int().nullable().optional().default(null),
  pid_page: z.number().int().nullable().optional().default(null),
  reference_image_url: z.string().max(500).nullable().optional().default(null),
  reference_crop_hash: z.string().max(128).nullable().optional().default(null),
  review_reason: z.string().max(500).nullable().optional().default(null),
});

export const LegendSchema = z.object({
  name: z.string().min(1, "Name required").max(200),
  description: z.string().max(2000).nullable().optional().default(null),
  status: z.enum(["ACTIVE", "DRAFT"]).optional().default("ACTIVE"),
});

export type LegendSymbolInput = z.infer<typeof LegendSymbolSchema>;
export type LegendInput = z.infer<typeof LegendSchema>;

// ─── Tag pattern validation ─────────────────────────────────────────────────
// Format valid bersifat dinamis mengikuti standar perusahaan:
//   - Klasik: P-###, V-###, FIC-###, PSV, XV-***
//   - Multi-segmen / prefix tetap: 10-GTV-###, 30756-PT-####
//   - Dengan placeholder & suffix: {FIELD}-VLV-####/00, {UNIT}-{CODE}-###, VLV-####/00
// Mengembalikan null jika valid, atau pesan error jika tidak valid.
export function validateTagPattern(pattern: string | null | undefined): string | null {
  if (pattern == null || String(pattern).trim() === '') return null;
  const p = String(pattern).trim().toUpperCase();
  if (p.length > 60) return 'Tag pattern too long (max 60 chars)';

  // Reject regex syntax (AI sometimes returns regex instead of tag pattern)
  if (
    p.includes('|') ||
    p.includes('^') ||
    p.includes('$') ||
    p.includes('\\') ||
    p.includes('(') ||
    p.includes(')') ||
    p.includes('[') ||
    p.includes(']') ||
    p.includes('+') ||
    p.includes('?')
  ) {
    return 'Invalid tag pattern — do not use regex syntax. Use format like P-###, 10-GTV-###, or {FIELD}-VLV-####/00';
  }

  if (/\s/.test(p)) {
    return 'Invalid tag pattern — spaces are not allowed inside a tag pattern';
  }

  // Verify well-formed {TOKEN} placeholders (alphanumeric/underscore only)
  const strippedPlaceholders = p.replace(/\{[A-Z0-9_]{1,20}\}/g, 'TOK');
  if (strippedPlaceholders.includes('{') || strippedPlaceholders.includes('}')) {
    return 'Invalid tag pattern — malformed placeholder braces (use e.g. {FIELD})';
  }

  if (!/^[A-Z0-9][A-Z0-9\-_\/\#\*]*$/.test(strippedPlaceholders) || !/[A-Z]/.test(strippedPlaceholders)) {
    return 'Invalid tag pattern — use format like P-###, FIC-####, {FIELD}-VLV-####/00';
  }

  return null;
}
