import { pool } from '@/lib/db';
import { env } from '@/lib/env';

export type AIProvider = 'agy_headless' | 'gemini' | 'openai' | 'anthropic' | 'deepseek';

export const VALID_AI_PROVIDERS: readonly AIProvider[] = [
  'agy_headless',
  'gemini',
  'openai',
  'anthropic',
  'deepseek',
] as const;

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

export function getActiveApiKey(cfg: AiConfig): string | undefined {
  switch (cfg.provider) {
    case 'gemini':
      return cfg.geminiKey;
    case 'openai':
      return cfg.openaiKey;
    case 'anthropic':
      return cfg.anthropicKey;
    case 'deepseek':
      return cfg.deepseekKey;
    default:
      return undefined;
  }
}

export function getActiveModelName(cfg: AiConfig): string {
  switch (cfg.provider) {
    case 'openai':
      return cfg.openaiModel;
    case 'anthropic':
      return cfg.anthropicModel;
    case 'deepseek':
      return cfg.deepseekModel;
    case 'gemini':
    case 'agy_headless':
    default:
      return cfg.geminiModel;
  }
}

export function normalizeProvider(raw: unknown): AIProvider {
  const lower = String(raw || '').trim().toLowerCase();
  return (VALID_AI_PROVIDERS as readonly string[]).includes(lower)
    ? (lower as AIProvider)
    : env.AI_PROVIDER;
}

let cache: { cfg: AiConfig; at: number } | null = null;
const TTL_MS = 30_000;

export function clearAiConfigCache(): void {
  cache = null;
}

export async function ensureAiSettingsColumns(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  if (g.__tagflowAiSettingsSchemaEnsured) return;
  if (g.__tagflowAiSettingsSchemaPromise) {
    await (g.__tagflowAiSettingsSchemaPromise as Promise<void>);
    return;
  }

  const task = (async () => {
    try {
      await pool.query(
        `ALTER TABLE settings
           ADD COLUMN IF NOT EXISTS openai_api_key TEXT,
           ADD COLUMN IF NOT EXISTS openai_model VARCHAR(100) DEFAULT 'gpt-4o',
           ADD COLUMN IF NOT EXISTS openai_base_url TEXT DEFAULT NULL,
           ADD COLUMN IF NOT EXISTS anthropic_api_key TEXT,
           ADD COLUMN IF NOT EXISTS anthropic_model VARCHAR(100) DEFAULT 'claude-3-7-sonnet-20250219'`
      );
      g.__tagflowAiSettingsSchemaEnsured = true;
    } catch (err) {
      console.warn('[ai-config] Failed to ensure settings AI columns:', err instanceof Error ? err.message : err);
    } finally {
      g.__tagflowAiSettingsSchemaPromise = undefined;
    }
  })();

  g.__tagflowAiSettingsSchemaPromise = task;
  await task;
}

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);

function resolveEffort(raw: unknown): 'low' | 'medium' | 'high' | 'xhigh' {
  if (typeof raw === 'string' && VALID_EFFORTS.has(raw)) {
    return raw as 'low' | 'medium' | 'high' | 'xhigh';
  }
  return env.AGY_DETECTION_EFFORT;
}

function cleanSecret(val: unknown, fallback?: string): string | undefined {
  const s = typeof val === 'string' ? val.trim() : '';
  if (s) return s;
  const fb = fallback?.trim();
  return fb || undefined;
}

export async function getAiConfig(opts?: { force?: boolean }): Promise<AiConfig> {
  if (!opts?.force && cache && Date.now() - cache.at < TTL_MS) return cache.cfg;

  try {
    await ensureAiSettingsColumns();
    const r = await pool.query(
      `SELECT ai_provider, 
              gemini_api_key, deepseek_api_key, openai_api_key, anthropic_api_key,
              gemini_model, deepseek_model, openai_model, openai_base_url, anthropic_model,
              tuning
       FROM settings WHERE id=1`
    );
    const row = r.rows[0];
    if (row) {
      const provider = normalizeProvider(row.ai_provider);
      const tuningObj = row.tuning && typeof row.tuning === 'object' ? (row.tuning as Record<string, unknown>) : null;
      const tuningModel = tuningObj?.model && typeof tuningObj.model === 'object'
        ? (tuningObj.model as Record<string, unknown>)
        : null;

      const cfg: AiConfig = {
        provider,
        geminiKey: cleanSecret(row.gemini_api_key, env.GEMINI_API_KEY),
        openaiKey: cleanSecret(row.openai_api_key, env.OPENAI_API_KEY),
        anthropicKey: cleanSecret(row.anthropic_api_key, env.ANTHROPIC_API_KEY),
        deepseekKey: cleanSecret(row.deepseek_api_key, env.DEEPSEEK_API_KEY),
        geminiModel: (row.gemini_model as string | null)?.trim() || env.GEMINI_MODEL,
        openaiModel: (row.openai_model as string | null)?.trim() || env.OPENAI_MODEL,
        openaiBaseUrl: cleanSecret(row.openai_base_url, env.OPENAI_BASE_URL),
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
    provider: normalizeProvider(env.AI_PROVIDER),
    geminiKey: cleanSecret(undefined, env.GEMINI_API_KEY),
    openaiKey: cleanSecret(undefined, env.OPENAI_API_KEY),
    anthropicKey: cleanSecret(undefined, env.ANTHROPIC_API_KEY),
    deepseekKey: cleanSecret(undefined, env.DEEPSEEK_API_KEY),
    geminiModel: env.GEMINI_MODEL,
    openaiModel: env.OPENAI_MODEL,
    openaiBaseUrl: cleanSecret(undefined, env.OPENAI_BASE_URL),
    anthropicModel: env.ANTHROPIC_MODEL,
    deepseekModel: env.DEEPSEEK_MODEL,
    effort: env.AGY_DETECTION_EFFORT,
  };
  cache = { cfg, at: Date.now() };
  return cfg;
}
