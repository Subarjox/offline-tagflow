/**
 * Structured Feature Extractor (Offline-Tagflow)
 *
 * Routes via unified Vision Task runner (AGY CLI or configured API Key provider).
 */

import { runVisionTask } from '@/lib/ai-providers';
import { getAiConfig } from '@/lib/ai-config';

export interface SymbolFeatures {
  shape: string;
  inside_text: string | null;
  connection: string;
  line_count: number;
  filled: boolean;
  orientation: string;
  category_hint: string;
  has_actuator: boolean;
  has_arrow: boolean;
  aspect_ratio: string;
}

const FEATURE_PROMPT = `Analyze this P&ID symbol and return ONLY structured visual attributes as valid JSON:
{
  "shape": "circle|diamond|rectangle|triangle|parallelogram|hexagon|other",
  "inside_text": "letters inside symbol OR null",
  "connection": "process_line|instrument_line|dashed_line|none",
  "line_count": 0,
  "filled": false,
  "orientation": "horizontal|vertical|diagonal|any",
  "category_hint": "instrument|equipment|valve|safety|unknown",
  "has_actuator": false,
  "has_arrow": false,
  "aspect_ratio": "square|wide|tall"
}`;

export async function extractSymbolFeatures(
  imageBase64: string
): Promise<SymbolFeatures | null> {
  try {
    const aiCfg = await getAiConfig();
    const res = await runVisionTask({
      agyPrompt: FEATURE_PROMPT,
      apiPrompt: FEATURE_PROMPT,
      images: imageBase64 ? [{ base64: imageBase64, mimeType: 'image/png' }] : [],
      aiConfig: aiCfg,
      effort: 'low',
      responseFormat: 'json',
      logLabel: 'feature-extract',
    });

    if (res.parsedJson && typeof res.parsedJson === 'object') {
      const p = res.parsedJson as Record<string, unknown>;
      return {
        shape: String(p.shape ?? 'other').toLowerCase(),
        inside_text: p.inside_text ? String(p.inside_text).toUpperCase() : null,
        connection: String(p.connection ?? 'none').toLowerCase(),
        line_count: Math.max(0, Math.min(8, Number(p.line_count) || 0)),
        filled: Boolean(p.filled),
        orientation: String(p.orientation ?? 'any').toLowerCase(),
        category_hint: String(p.category_hint ?? 'unknown').toLowerCase(),
        has_actuator: Boolean(p.has_actuator),
        has_arrow: Boolean(p.has_arrow),
        aspect_ratio: String(p.aspect_ratio ?? 'square').toLowerCase(),
      };
    }
    return null;
  } catch (err) {
    console.warn('[feature-extractor] extraction failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

export function serializeFeatures(f: SymbolFeatures): string {
  const parts: string[] = [
    `shape=${f.shape}`,
    `inside_text=${f.inside_text ?? 'none'}`,
    `connection=${f.connection}`,
    `line_count=${f.line_count}`,
    `filled=${f.filled}`,
    `orientation=${f.orientation}`,
    `category=${f.category_hint}`,
    `has_actuator=${f.has_actuator}`,
    `has_arrow=${f.has_arrow}`,
    `aspect_ratio=${f.aspect_ratio}`,
  ];
  return parts.join(';');
}

export async function imageToCanonical(imageBase64: string): Promise<{
  features: SymbolFeatures;
  canonical: string;
} | null> {
  const features = await extractSymbolFeatures(imageBase64);
  if (!features) return null;
  return { features, canonical: serializeFeatures(features) };
}

export function parseCanonical(canonical: string): Partial<SymbolFeatures> {
  const result: Partial<SymbolFeatures> = {};
  for (const part of canonical.split(';')) {
    const [key, val] = part.trim().split('=');
    if (!key || !val) continue;
    switch (key) {
      case 'shape': result.shape = val; break;
      case 'inside_text': result.inside_text = val === 'none' ? null : val; break;
      case 'connection': result.connection = val; break;
      case 'line_count': result.line_count = parseInt(val); break;
      case 'filled': result.filled = val === 'true'; break;
      case 'orientation': result.orientation = val; break;
      case 'category': result.category_hint = val; break;
      case 'has_actuator': result.has_actuator = val === 'true'; break;
      case 'has_arrow': result.has_arrow = val === 'true'; break;
      case 'aspect_ratio': result.aspect_ratio = val; break;
    }
  }
  return result;
}
