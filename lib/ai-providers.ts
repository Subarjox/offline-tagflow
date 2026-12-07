/**
 * Unified AI Vision Provider Adapter & Router (Offline-Tagflow)
 *
 * Isolates the existing Antigravity CLI (`agy_headless`) path completely while supporting
 * direct HTTP API Key providers: Gemini, DeepSeek, Anthropic, and OpenAI-Compatible.
 */
import fs from 'fs';
import path from 'path';
import {
  runAntigravityHeadless,
  getAgyStatus,
  resolveValidAgyModel,
  AgyFatalError,
  AgyCancelledError,
} from '@/lib/antigravity-headless-client';
import {
  getAiConfig,
  getActiveApiKey,
  getActiveModelName,
  type AiConfig,
  type AIProvider,
} from '@/lib/ai-config';
import { getTuning } from '@/lib/tuning';

export interface VisionImageInput {
  base64: string;
  mimeType?: string;
}

export interface VisionCompletionOptions {
  model?: string;
  prompt: string;
  systemPrompt?: string;
  imageBase64?: string;
  mimeType?: string;
  images?: VisionImageInput[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'json' | 'text';
  responseSchema?: unknown;
  inlineCropCrops?: Map<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface VisionCompletionResult {
  text: string;
  parsedJson?: Record<string, unknown> | null;
  provider: 'gemini' | 'openai' | 'anthropic' | 'deepseek';
  model: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export interface IVisionProvider {
  readonly name: string;
  generateVisionCompletion(options: VisionCompletionOptions): Promise<VisionCompletionResult>;
  scanModels(apiKey: string): Promise<string[]>;
}

export type VisionFatalCode =
  | 'MISSING_API_KEY'
  | 'AUTH_ERROR'
  | 'INSUFFICIENT_BALANCE'
  | 'UNSUPPORTED_VISION_MODEL'
  | 'INVALID_CONFIG';

export class VisionFatalError extends Error {
  readonly code: VisionFatalCode;

  constructor(code: VisionFatalCode, message: string) {
    super(message);
    this.name = 'VisionFatalError';
    this.code = code;
  }
}

export function isFatalVisionError(err: unknown): boolean {
  return err instanceof AgyFatalError || err instanceof VisionFatalError;
}

class TransientHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'TransientHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(30_000, Math.max(500, Math.round(secs * 1000)));
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(30_000, diff);
  }
  return undefined;
}

function salvageTruncatedJsonArray(raw: string): Record<string, unknown> | null {
  for (const key of ['detections', 'items', 'symbols', 'layers']) {
    const m = raw.match(new RegExp(`"${key}"\\s*:\\s*\\[`));
    if (!m || m.index === undefined) continue;

    let i = m.index + m[0].length;
    const len = raw.length;
    const items: unknown[] = [];
    let depth = 0;
    let objStart = -1;
    let inString = false;
    let escaped = false;

    while (i < len) {
      const ch = raw[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        i++;
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        if (depth === 0) objStart = i;
        depth++;
      } else if (ch === '}') {
        if (depth > 0) {
          depth--;
          if (depth === 0 && objStart !== -1) {
            try {
              const parsed = JSON.parse(raw.slice(objStart, i + 1));
              if (parsed && typeof parsed === 'object') items.push(parsed);
            } catch {
              // skip malformed object
            }
            objStart = -1;
          }
        }
      } else if (ch === ']' && depth === 0) {
        break;
      }
      i++;
    }

    if (items.length > 0) {
      return { [key]: items };
    }
  }
  return null;
}

export function extractJsonObjectFromText(raw: string): Record<string, unknown> | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  const withoutFences = trimmed
    .replace(/^```(?:json)?\s*\r?\n?/i, '')
    .replace(/\r?\n?```\s*$/i, '')
    .trim();

  for (const candidate of [withoutFences, trimmed]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      if (Array.isArray(parsed)) {
        return { items: parsed };
      }
    } catch {
      // fall through to brace / truncated array salvage
    }
  }

  const firstBrace = withoutFences.indexOf('{');
  const lastBrace = withoutFences.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const slice = withoutFences.slice(firstBrace, lastBrace + 1);
      const parsed = JSON.parse(slice);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through to truncated array salvage
    }
  }

  return salvageTruncatedJsonArray(withoutFences);
}

function collectImages(options: VisionCompletionOptions): Array<{ base64: string; mimeType: string }> {
  const list: Array<{ base64: string; mimeType: string }> = [];
  if (options.imageBase64) {
    list.push({
      base64: options.imageBase64.replace(/^data:[^;]+;base64,/, ''),
      mimeType: options.mimeType || 'image/png',
    });
  }
  if (Array.isArray(options.images)) {
    for (const img of options.images) {
      if (!img?.base64) continue;
      list.push({
        base64: img.base64.replace(/^data:[^;]+;base64,/, ''),
        mimeType: img.mimeType || options.mimeType || 'image/png',
      });
    }
  }
  return list;
}

function detectImageMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

function combineSignals(signal?: AbortSignal, timeoutMs = 180_000): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason);
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

export function buildOpenAIChatCompletionsUrl(baseUrl: string, isDeepSeek = false): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (isDeepSeek) return `${clean}/chat/completions`;
  if (/\/v\d+(?:\.\d+)?$/i.test(clean) || /\/openai$/i.test(clean)) {
    return `${clean}/chat/completions`;
  }
  return `${clean}/v1/chat/completions`;
}

// ─── 1. Antigravity Headless CLI Adapter (Untouched `agy` behavior) ──────────

export class AntigravityVisionAdapter implements IVisionProvider {
  readonly name = 'gemini';

  async generateVisionCompletion(options: VisionCompletionOptions): Promise<VisionCompletionResult> {
    const res = await runAntigravityHeadless({
      prompt: options.prompt,
      model: options.model,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    return {
      text: res.rawResponse,
      parsedJson: (res.parsedJson as Record<string, unknown>) || null,
      provider: 'gemini',
      model: options.model || 'agy-cli-default',
      usage: res.usage
        ? {
            promptTokens: res.usage.inputTokens,
            completionTokens: res.usage.outputTokens,
            totalTokens: res.usage.totalTokens,
          }
        : undefined,
    };
  }

  async scanModels(_apiKey?: string): Promise<string[]> {
    const status = await getAgyStatus();
    return status.models.map(m => m.id);
  }
}

// ─── 2. OpenAI-Compatible Adapter (DeepSeek / OpenAI / OpenRouter / Local VLM) ───

export class OpenAICompatibleVisionAdapter implements IVisionProvider {
  readonly name: 'openai' | 'deepseek';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly defaultModel: string;

  constructor(opts: {
    provider: 'openai' | 'deepseek';
    apiKey: string;
    baseUrl: string;
    defaultModel: string;
  }) {
    this.name = opts.provider;
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.defaultModel = opts.defaultModel;
  }

  async generateVisionCompletion(options: VisionCompletionOptions): Promise<VisionCompletionResult> {
    const model = options.model || this.defaultModel;
    const imgs = collectImages(options);
    const url = buildOpenAIChatCompletionsUrl(this.baseUrl, this.name === 'deepseek');

    const messages: Array<Record<string, unknown>> = [];
    if (options.systemPrompt) {
      messages.push({ role: 'system', content: options.systemPrompt });
    }

    if (imgs.length > 0) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: options.prompt },
          ...imgs.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
          })),
        ],
      });
    } else {
      messages.push({ role: 'user', content: options.prompt });
    }

    let useJsonFormat = options.responseFormat === 'json';
    // Use `reasoning_effort: 'low'` on DeepSeek Vision (`deepseek-flash`) so it avoids
    // coordinate extrapolation loops (which occur when thinking is disabled) while
    // leaving ample room inside 32K tokens for dense P&ID JSON output.
    let useLowReasoning = this.name === 'deepseek';
    let maxTokensToSend = options.maxTokens ?? (this.name === 'deepseek' ? 32768 : 16384);

    const executeRequest = async (): Promise<Response> => {
      const payload: Record<string, unknown> = {
        model,
        messages,
        temperature: options.temperature ?? 0.1,
        max_tokens: maxTokensToSend,
      };
      if (useJsonFormat) {
        payload.response_format = { type: 'json_object' };
      }
      if (useLowReasoning) {
        payload.reasoning_effort = 'low';
      }

      const { signal, cleanup } = combineSignals(options.signal, options.timeoutMs ?? 180_000);
      try {
        return await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal,
        });
      } finally {
        cleanup();
      }
    };

    let res = await executeRequest();
    for (let compatRetry = 0; compatRetry < 2 && res.status === 400; compatRetry++) {
      const errPreview = await res.clone().text().catch(() => '');
      if (/image_url|does not support.*image|multimodal|unknown variant.*image|expected.*string|vision/i.test(errPreview)) {
        break;
      }
      let changed = false;
      if (useLowReasoning && /reasoning_effort|thinking|unknown.*field|extra_forbidden/i.test(errPreview)) {
        useLowReasoning = false;
        changed = true;
      }
      if (useJsonFormat && /response_format|json_object/i.test(errPreview)) {
        useJsonFormat = false;
        changed = true;
      }
      if (maxTokensToSend > 8192 && /max_tokens|maximum context|range/i.test(errPreview)) {
        maxTokensToSend = 8192;
        changed = true;
      }
      if (!changed) break;
      res = await executeRequest();
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      if (res.status === 401 || res.status === 403) {
        throw new VisionFatalError('AUTH_ERROR', `API Key ${this.name} tidak valid atau tidak memiliki izin (${res.status}).`);
      }
      if (res.status === 402) {
        throw new VisionFatalError('INSUFFICIENT_BALANCE', `Saldo/kuota API ${this.name} habis (HTTP 402).`);
      }
      if (
        res.status === 400 &&
        /image_url|does not support.*image|multimodal|unknown variant.*image|expected.*string|vision/i.test(errText)
      ) {
        throw new VisionFatalError(
          'UNSUPPORTED_VISION_MODEL',
          `Model "${model}" pada ${this.name} tidak mendukung input gambar/vision. Pilih model Vision (mis. deepseek-flash untuk DeepSeek atau gpt-4o untuk OpenAI-Compatible). Detail: ${errText.slice(0, 220)}`,
        );
      }
      if (res.status === 404) {
        throw new VisionFatalError('INVALID_CONFIG', `Model atau endpoint "${model}" tidak ditemukan di ${url} (HTTP 404).`);
      }
      if (res.status === 429 || res.status >= 500) {
        const retryMs = parseRetryAfterMs(res.headers.get('retry-after'));
        throw new TransientHttpError(res.status, `${this.name} API error (${res.status}): ${errText.slice(0, 300)}`, retryMs);
      }
      throw new Error(`${this.name} API error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string | Array<{ text?: string }> };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };

    const choice = data.choices?.[0];
    const finishReason = choice?.finish_reason;
    const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    if (finishReason === 'length') {
      console.warn(
        `[ai-providers] ${this.name} (${model}) response hit max_tokens=${maxTokensToSend} (completion=${data.usage?.completion_tokens ?? '?'}, reasoning=${reasoningTokens}); attempting JSON array salvage.`,
      );
    }

    const rawContent = choice?.message?.content;
    const text = Array.isArray(rawContent)
      ? rawContent.map((p) => p?.text || '').join('\n')
      : String(rawContent || '');

    return {
      text,
      parsedJson: extractJsonObjectFromText(text),
      provider: this.name,
      model,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined,
    };
  }

  async scanModels(apiKey: string): Promise<string[]> {
    const modelsUrl = `${this.baseUrl.replace(/\/chat\/completions$/i, '')}${this.name === 'deepseek' ? '/models' : /\/v\d+/i.test(this.baseUrl) ? '/models' : '/v1/models'}`;
    const res = await fetch(modelsUrl, {
      headers: { Authorization: `Bearer ${apiKey || this.apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    return (data.data || []).map((m) => m.id).filter((id): id is string => Boolean(id));
  }
}

// ─── 3. Google Gemini REST API Adapter ────────────────────────────────────────

export class GeminiApiVisionAdapter implements IVisionProvider {
  readonly name = 'gemini';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly defaultModel: string;

  constructor(opts: { apiKey: string; baseUrl: string; defaultModel: string }) {
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.defaultModel = opts.defaultModel;
  }

  async generateVisionCompletion(options: VisionCompletionOptions): Promise<VisionCompletionResult> {
    const model = (options.model || this.defaultModel).replace(/^models\//, '');
    const imgs = collectImages(options);
    const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const parts: Array<Record<string, unknown>> = [
      ...imgs.map((img) => ({
        inline_data: {
          mime_type: img.mimeType,
          data: img.base64,
        },
      })),
      { text: options.prompt },
    ];

    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: options.temperature ?? 0.1,
        maxOutputTokens: options.maxTokens ?? 8192,
        ...(options.responseFormat === 'json' ? { responseMimeType: 'application/json' } : {}),
      },
    };
    if (options.systemPrompt) {
      body.systemInstruction = { parts: [{ text: options.systemPrompt }] };
    }

    const { signal, cleanup } = combineSignals(options.signal, options.timeoutMs ?? 180_000);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(body),
        signal,
      });
    } finally {
      cleanup();
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      if (res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid/i.test(errText)) {
        throw new VisionFatalError('AUTH_ERROR', 'Gemini API Key tidak valid atau belum diaktifkan di Google AI Studio.');
      }
      if (res.status === 404) {
        throw new VisionFatalError('INVALID_CONFIG', `Model Gemini "${model}" tidak ditemukan atau tidak tersedia untuk generateContent.`);
      }
      throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
    };

    const text = (data.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join('\n');

    return {
      text,
      parsedJson: extractJsonObjectFromText(text),
      provider: 'gemini',
      model,
      usage: data.usageMetadata
        ? {
            promptTokens: data.usageMetadata.promptTokenCount,
            completionTokens: data.usageMetadata.candidatesTokenCount,
            totalTokens: data.usageMetadata.totalTokenCount,
          }
        : undefined,
    };
  }

  async scanModels(apiKey: string): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/v1beta/models?pageSize=100`, {
      headers: { 'x-goog-api-key': apiKey || this.apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    return (data.models || [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => (m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  }
}

// ─── 4. Anthropic Claude Vision Adapter ───────────────────────────────────────

export class AnthropicVisionAdapter implements IVisionProvider {
  readonly name = 'anthropic';
  private readonly apiKey: string;
  private readonly defaultModel: string;

  constructor(opts: { apiKey: string; defaultModel: string }) {
    this.apiKey = opts.apiKey;
    this.defaultModel = opts.defaultModel;
  }

  async generateVisionCompletion(options: VisionCompletionOptions): Promise<VisionCompletionResult> {
    const model = options.model || this.defaultModel;
    const imgs = collectImages(options);

    const content: Array<Record<string, unknown>> = [
      ...imgs.map((img) => ({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType,
          data: img.base64,
        },
      })),
      { type: 'text', text: options.prompt },
    ];

    const body: Record<string, unknown> = {
      model,
      max_tokens: options.maxTokens ?? 4096,
      temperature: options.temperature ?? 0.1,
      messages: [{ role: 'user', content }],
    };
    if (options.systemPrompt) {
      body.system = options.systemPrompt;
    }

    const { signal, cleanup } = combineSignals(options.signal, options.timeoutMs ?? 180_000);
    let res: Response;
    try {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal,
      });
    } finally {
      cleanup();
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      if (res.status === 401 || res.status === 403) {
        throw new VisionFatalError('AUTH_ERROR', 'Anthropic API Key tidak valid atau ditolak.');
      }
      if (res.status === 402 || /credit balance|billing/i.test(errText)) {
        throw new VisionFatalError('INSUFFICIENT_BALANCE', 'Kredit akun Anthropic tidak mencukupi.');
      }
      if (res.status === 404) {
        throw new VisionFatalError('INVALID_CONFIG', `Model Anthropic "${model}" tidak ditemukan.`);
      }
      throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (data.content || [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text || '')
      .join('\n');

    return {
      text,
      parsedJson: extractJsonObjectFromText(text),
      provider: 'anthropic',
      model,
      usage: data.usage
        ? {
            promptTokens: data.usage.input_tokens,
            completionTokens: data.usage.output_tokens,
            totalTokens: (data.usage.input_tokens || 0) + (data.usage.output_tokens || 0),
          }
        : undefined,
    };
  }

  async scanModels(): Promise<string[]> {
    return [
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-haiku-20241022',
    ];
  }
}

// ─── Provider Factory ─────────────────────────────────────────────────────────

export async function getVisionProvider(overrideConfig?: Partial<AiConfig>): Promise<IVisionProvider> {
  const base = await getAiConfig();
  const cfg: AiConfig = { ...base, ...overrideConfig };
  const tuning = await getTuning().catch(() => null);

  if (cfg.provider === 'agy_headless') {
    return new AntigravityVisionAdapter();
  }

  const key = getActiveApiKey(cfg);
  if (!key) {
    throw new VisionFatalError(
      'MISSING_API_KEY',
      `API Key untuk provider "${cfg.provider}" belum diisi di halaman Settings.`,
    );
  }

  switch (cfg.provider) {
    case 'gemini':
      return new GeminiApiVisionAdapter({
        apiKey: key,
        baseUrl: tuning?.model.geminiBaseUrl || 'https://generativelanguage.googleapis.com',
        defaultModel: cfg.geminiModel,
      });
    case 'deepseek':
      return new OpenAICompatibleVisionAdapter({
        provider: 'deepseek',
        apiKey: key,
        baseUrl: tuning?.model.deepseekBaseUrl || 'https://api.deepseek.com',
        defaultModel: cfg.deepseekModel,
      });
    case 'openai':
      return new OpenAICompatibleVisionAdapter({
        provider: 'openai',
        apiKey: key,
        baseUrl: cfg.openaiBaseUrl || 'https://api.openai.com/v1',
        defaultModel: cfg.openaiModel,
      });
    case 'anthropic':
      return new AnthropicVisionAdapter({
        apiKey: key,
        defaultModel: cfg.anthropicModel,
      });
    default:
      return new AntigravityVisionAdapter();
  }
}

export function makeVisionProvider(): IVisionProvider {
  return new AntigravityVisionAdapter();
}

// ─── Unified Task Runner (Preserves AGY CLI + Adds HTTP API Key Path) ────────

export interface RunVisionTaskOptions {
  /** Prompt tailored for Antigravity headless CLI (`read_file` / `write_file` disk workflow). */
  agyPrompt: string;
  /** Prompt tailored for HTTP Vision APIs (no CLI file tools; returns JSON directly). */
  apiPrompt: string;
  /** Disk image paths automatically base64-encoded when running via HTTP API Key. */
  imagePaths?: string[];
  /** Additional in-memory base64 images (used when running via HTTP API Key). */
  images?: VisionImageInput[];
  aiConfig?: AiConfig;
  /** Explicit model override (optional; otherwise resolved from aiConfig). */
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  timeoutMs?: number;
  maxTokens?: number;
  responseFormat?: 'json' | 'text';
  logLabel?: string;
  signal?: AbortSignal;
}

export interface RunVisionTaskResult {
  rawResponse: string;
  parsedJson: unknown;
  durationSeconds: number;
  status: string;
  provider: AIProvider;
  model: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export async function runVisionTask(opts: RunVisionTaskOptions): Promise<RunVisionTaskResult> {
  const aiCfg = opts.aiConfig ?? (await getAiConfig());

  // Path A: Antigravity Headless CLI — 100% unchanged behavior
  if (aiCfg.provider === 'agy_headless') {
    const model = opts.model ?? (await resolveValidAgyModel(aiCfg.geminiModel));
    const res = await runAntigravityHeadless({
      prompt: opts.agyPrompt,
      model,
      effort: opts.effort ?? aiCfg.effort,
      timeoutMs: opts.timeoutMs,
      logLabel: opts.logLabel,
      signal: opts.signal,
    });
    return {
      rawResponse: res.rawResponse,
      parsedJson: res.parsedJson,
      durationSeconds: res.durationSeconds,
      status: res.status,
      provider: 'agy_headless',
      model: model || 'agy-cli-default',
      usage: res.usage,
    };
  }

  // Path B: HTTP API Key Vision Provider
  const startedAt = Date.now();
  const provider = await getVisionProvider(aiCfg);
  const model = opts.model || getActiveModelName(aiCfg);

  const encodedImages: VisionImageInput[] = [...(opts.images || [])];
  for (const imgPath of opts.imagePaths || []) {
    if (!imgPath || !fs.existsSync(imgPath)) continue;
    const buf = fs.readFileSync(imgPath);
    encodedImages.push({
      base64: buf.toString('base64'),
      mimeType: detectImageMimeType(imgPath),
    });
  }

  const maxAttempts = 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (opts.signal?.aborted) {
      throw new AgyCancelledError();
    }
    try {
      const completion = await provider.generateVisionCompletion({
        model,
        prompt: opts.apiPrompt,
        images: encodedImages,
        temperature: 0.1,
        maxTokens: opts.maxTokens ?? (aiCfg.provider === 'deepseek' ? 32768 : 16384),
        responseFormat: opts.responseFormat ?? 'json',
        timeoutMs: opts.timeoutMs ?? 180_000,
        signal: opts.signal,
      });

      const durationSeconds = (Date.now() - startedAt) / 1000;
      return {
        rawResponse: completion.text,
        parsedJson: completion.parsedJson,
        durationSeconds,
        status: 'completed',
        provider: aiCfg.provider,
        model: completion.model,
        usage: completion.usage
          ? {
              inputTokens: completion.usage.promptTokens,
              outputTokens: completion.usage.completionTokens,
              totalTokens: completion.usage.totalTokens,
            }
          : undefined,
      };
    } catch (err) {
      if (err instanceof VisionFatalError || err instanceof AgyFatalError || err instanceof AgyCancelledError) {
        throw err;
      }
      if (opts.signal?.aborted) {
        throw new AgyCancelledError();
      }
      lastErr = err;
      if (attempt < maxAttempts) {
        const baseDelay =
          err instanceof TransientHttpError && err.retryAfterMs !== undefined
            ? err.retryAfterMs
            : 2000 * Math.pow(2.5, attempt - 1);
        const jitter = Math.round(Math.random() * 600);
        const delayMs = Math.min(30_000, baseDelay + jitter);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'HTTP Vision request failed'));
}

export type ProviderPreflightResult =
  | { ok: true; provider: AIProvider }
  | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Shared pre-flight check for detection & legend API routes:
 * - For `agy_headless`: preserves exact tiered AGY quota guard (<= 5% / <= 2%).
 * - For HTTP API Key providers: bypasses AGY quota checks and verifies an API key is configured.
 */
export async function checkActiveProviderReadyForJob(opts?: {
  isRegionScreenshot?: boolean;
  regionBoxCount?: number;
  actionLabel?: string;
}): Promise<ProviderPreflightResult> {
  const aiCfg = await getAiConfig({ force: true });

  if (aiCfg.provider !== 'agy_headless') {
    const key = getActiveApiKey(aiCfg);
    if (!key) {
      return {
        ok: false,
        status: 400,
        body: {
          error: `API Key untuk provider "${aiCfg.provider}" belum dikonfigurasi di halaman Settings.`,
        },
      };
    }
    return { ok: true, provider: aiCfg.provider };
  }

  const { getAgyUsage } = await import('@/lib/antigravity-headless-client');
  const agyUsage = await getAgyUsage(true);
  if (agyUsage.available) {
    const tooManyRegionBoxes = Boolean(opts?.isRegionScreenshot) && (opts?.regionBoxCount ?? 0) > 2;
    const blockedByQuota = opts?.isRegionScreenshot
      ? agyUsage.isExhausted || (tooManyRegionBoxes && agyUsage.isFullScanBlocked)
      : agyUsage.isFullScanBlocked;

    if (blockedByQuota) {
      const fallbackMsg = opts?.actionLabel
        ? `Kuota Antigravity CLI <= 5%. Tunggu reset sebelum ${opts.actionLabel}.`
        : 'Kuota Antigravity CLI menipis/habis. Tunggu reset kuota.';
      const msg =
        opts?.isRegionScreenshot && !agyUsage.isExhausted && tooManyRegionBoxes
          ? `Kuota sisa ${agyUsage.minRemainingPct}% (<= 5%). Mode Region Screenshot dibatasi maksimal 2 kotak sekaligus agar kuota tidak habis di tengah jalan.`
          : agyUsage.fullScanBlockedMessage || agyUsage.exhaustedMessage || fallbackMsg;
      return {
        ok: false,
        status: 429,
        body: {
          error: msg,
          quotaExceeded: true,
          usage: agyUsage,
        },
      };
    }
  }

  return { ok: true, provider: 'agy_headless' };
}

/**
 * Send a small 32x32 synthetic PNG to verify both API Key auth AND Vision (`image_url`/`inline_data`) support.
 */
export async function testVisionProviderConnection(opts: {
  provider: AIProvider;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}): Promise<{
  ok: boolean;
  provider: AIProvider;
  model: string;
  latencyMs: number;
  replyPreview?: string;
  availableModels?: string[];
  error?: string;
  code?: VisionFatalCode;
}> {
  const startedAt = Date.now();
  const baseCfg = await getAiConfig({ force: true });
  const targetProvider = opts.provider;

  if (targetProvider === 'agy_headless') {
    const status = await getAgyStatus();
    return {
      ok: status.installed && status.authenticated,
      provider: 'agy_headless',
      model: status.selectedModel || baseCfg.geminiModel,
      latencyMs: Date.now() - startedAt,
      availableModels: status.models.map((m) => m.id),
      error: !status.installed
        ? 'Antigravity CLI belum terpasang.'
        : !status.authenticated
          ? 'Antigravity CLI belum login OAuth.'
          : undefined,
    };
  }

  const overrideCfg: AiConfig = {
    ...baseCfg,
    provider: targetProvider,
    geminiKey: targetProvider === 'gemini' ? opts.apiKey?.trim() || baseCfg.geminiKey : baseCfg.geminiKey,
    deepseekKey: targetProvider === 'deepseek' ? opts.apiKey?.trim() || baseCfg.deepseekKey : baseCfg.deepseekKey,
    openaiKey: targetProvider === 'openai' ? opts.apiKey?.trim() || baseCfg.openaiKey : baseCfg.openaiKey,
    anthropicKey: targetProvider === 'anthropic' ? opts.apiKey?.trim() || baseCfg.anthropicKey : baseCfg.anthropicKey,
    geminiModel: targetProvider === 'gemini' && opts.model?.trim() ? opts.model.trim() : baseCfg.geminiModel,
    deepseekModel: targetProvider === 'deepseek' && opts.model?.trim() ? opts.model.trim() : baseCfg.deepseekModel,
    openaiModel: targetProvider === 'openai' && opts.model?.trim() ? opts.model.trim() : baseCfg.openaiModel,
    anthropicModel: targetProvider === 'anthropic' && opts.model?.trim() ? opts.model.trim() : baseCfg.anthropicModel,
    openaiBaseUrl: targetProvider === 'openai' && opts.baseUrl !== undefined ? opts.baseUrl.trim() || undefined : baseCfg.openaiBaseUrl,
  };

  const resolvedModel = getActiveModelName(overrideCfg);
  try {
    const sharp = (await import('sharp')).default;
    const pngBuf = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();

    const providerInstance = await getVisionProvider(overrideCfg);
    const [completion, modelsList] = await Promise.all([
      providerInstance.generateVisionCompletion({
        model: resolvedModel,
        prompt: 'Reply ONLY with JSON: {"ok":true,"vision":true}',
        images: [{ base64: pngBuf.toString('base64'), mimeType: 'image/png' }],
        responseFormat: 'json',
        maxTokens: 4096,
        temperature: 0,
        timeoutMs: 30_000,
      }),
      providerInstance.scanModels(getActiveApiKey(overrideCfg) || '').catch(() => []),
    ]);

    return {
      ok: true,
      provider: targetProvider,
      model: completion.model,
      latencyMs: Date.now() - startedAt,
      replyPreview: completion.text.slice(0, 120),
      availableModels: modelsList,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      provider: targetProvider,
      model: resolvedModel,
      latencyMs: Date.now() - startedAt,
      error: msg,
      code: err instanceof VisionFatalError ? err.code : undefined,
    };
  }
}
