import { pool } from '@/lib/db';
import { env } from '@/lib/env';

export type AIProvider = 'agy_headless' | 'gemini' | 'openai' | 'anthropic' | 'deepseek';

export interface AiConfig {
  provider: AIProvider;
  geminiKey: string | undefined;
  openaiKey: string | undefined;
  anthropicKey: string | undefined;
  deepseekKey: string | undefined;
  geminiModel: string;
  openaiModel: string;
  openaiBaseUrl?: string;
  anthropicModel: string;
  deepseekModel: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
}

let cache: { cfg: AiConfig; at: number } | null = null;
const TTL_MS = 30_000;

export function clearAiConfigCache(): void {
  cache = null;
}

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);

function resolveEffort(raw: unknown): 'low' | 'medium' | 'high' | 'xhigh' {
  if (typeof raw === 'string' && VALID_EFFORTS.has(raw)) {
    return raw as 'low' | 'medium' | 'high' | 'xhigh';
  }
  return env.AGY_DETECTION_EFFORT;
}

export async function getAiConfig(opts?: { force?: boolean }): Promise<AiConfig> {
  if (!opts?.force && cache && Date.now() - cache.at < TTL_MS) return cache.cfg;

  try {
    const r = await pool.query(
      `SELECT ai_provider, 
              gemini_api_key, deepseek_api_key, openai_api_key, anthropic_api_key,
              gemini_model, deepseek_model, openai_model, openai_base_url, anthropic_model,
              tuning
       FROM settings WHERE id=1`
    );
    const row = r.rows[0];
    if (row) {
      const rawProvider = String(row.ai_provider || '').toLowerCase();
      const provider: AIProvider = rawProvider === 'agy_headless' ? 'agy_headless' : 'agy_headless';
      const tuningObj = row.tuning && typeof row.tuning === 'object' ? (row.tuning as Record<string, unknown>) : null;
      const tuningModel = tuningObj?.model && typeof tuningObj.model === 'object'
        ? (tuningObj.model as Record<string, unknown>)
        : null;

      const cfg: AiConfig = {
        provider,
        geminiKey: undefined,
        openaiKey: undefined,
        anthropicKey: undefined,
        deepseekKey: undefined,
        geminiModel: (row.gemini_model as string | null)?.trim() || env.GEMINI_MODEL,
        openaiModel: (row.openai_model as string | null)?.trim() || env.OPENAI_MODEL,
        openaiBaseUrl: undefined,
        anthropicModel: (row.anthropic_model as string | null)?.trim() || env.ANTHROPIC_MODEL,
        deepseekModel: (row.deepseek_model as string | null)?.trim() || env.DEEPSEEK_MODEL,
        effort: resolveEffort(tuningModel?.agyEffort),
      };
      cache = { cfg, at: Date.now() };
      return cfg;
    }
  } catch {
    // DB unavailable
  }

  const cfg: AiConfig = {
    provider: 'agy_headless',
    geminiKey: undefined,
    openaiKey: undefined,
    anthropicKey: undefined,
    deepseekKey: undefined,
    geminiModel: env.GEMINI_MODEL,
    openaiModel: env.OPENAI_MODEL,
    openaiBaseUrl: undefined,
    anthropicModel: env.ANTHROPIC_MODEL,
    deepseekModel: env.DEEPSEEK_MODEL,
    effort: env.AGY_DETECTION_EFFORT,
  };
  cache = { cfg, at: Date.now() };
  return cfg;
}
