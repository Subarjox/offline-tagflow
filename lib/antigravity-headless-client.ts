/**
 * Antigravity Headless Client
 *
 * Bridge to invoke Antigravity CLI (`agy`) headlessly via Node.js child_process.
 * Now equipped with live console streaming, persistent disk logging, and execution audit.
 */
import { spawn, execSync, execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';

const execFileAsync = promisify(execFile);

export class AgyCancelledError extends Error {
  constructor(message = 'Antigravity Headless cancelled by user') {
    super(message);
    this.name = 'AgyCancelledError';
  }
}

export type AgyFatalErrorCode =
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'AUTH_EXPIRED'
  | 'INVALID_MODEL'
  | 'BINARY_MISSING';

export class AgyFatalError extends Error {
  readonly code: AgyFatalErrorCode;
  constructor(code: AgyFatalErrorCode, message: string) {
    super(message);
    this.name = 'AgyFatalError';
    this.code = code;
  }
}

export interface AgyUsageBucket {
  id: string;
  name: string;
  window: '5h' | 'weekly' | string;
  remainingFraction: number;
  remainingPct: number;
  resetTime: string | null;
  description: string;
}

export const AGY_REGION_BLOCK_FRACTION = 0.02; // 2% hard stop (even small Region-Screenshot)
export const AGY_FULL_BLOCK_FRACTION = 0.05;   // 5% stop for Full Detection & Legend scans
export const AGY_LOW_WARN_FRACTION = 0.20;     // 20% low-quota warning

export interface AgyUsageResult {
  available: boolean;
  buckets: AgyUsageBucket[];
  fiveHourPct: number | null;
  weeklyPct: number | null;
  minRemainingPct: number | null;
  isExhausted: boolean;
  isFullScanBlocked: boolean;
  isLow: boolean;
  exhaustedMessage: string | null;
  fullScanBlockedMessage: string | null;
  warningMessage: string | null;
  checkedAt: string;
}

export interface AntigravityPromptOptions {
  prompt: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  model?: string;
  timeoutMs?: number;
  cwd?: string;
  logLabel?: string;
  signal?: AbortSignal;
}

function killChildProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore', windowsHide: true });
      return;
    }
  } catch {
    // Fallback to Node child.kill if taskkill already exited
  }
}

export interface AntigravityResponse {
  conversationId: string;
  status: 'SUCCESS' | 'ERROR';
  rawResponse: string;
  parsedJson?: unknown;
  durationSeconds: number;
  logFilePath?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export interface AgyModelItem {
  id: string;
  name: string;
}

export interface AgyStatusResult {
  installed: boolean;
  version: string | null;
  authenticated: boolean;
  selectedModel: string;
  models: AgyModelItem[];
  binaryPath: string | null;
}

/**
 * Locate the agy executable on Windows or POSIX.
 */
export function getAgyBinaryPath(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const candidate = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return 'agy.exe';
  }
  return 'agy';
}

const AGY_MODEL_CACHE_TTL_MS = 60_000;
let agyModelCache: { models: AgyModelItem[]; authenticated: boolean; at: number } | null = null;

function parseAgyModelsOutput(modelsOutput: string): AgyModelItem[] {
  const parsed: AgyModelItem[] = [];
  for (const line of modelsOutput.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('Fetching')) continue;
    const parts = trimmed.split('\t');
    if (parts.length >= 2) {
      parsed.push({ id: parts[0].trim(), name: parts[1].trim() });
    } else {
      parsed.push({ id: trimmed, name: trimmed });
    }
  }
  return parsed;
}

export async function getAvailableAgyModels(force = false): Promise<{
  authenticated: boolean;
  models: AgyModelItem[];
}> {
  if (!force && agyModelCache && Date.now() - agyModelCache.at < AGY_MODEL_CACHE_TTL_MS) {
    return { authenticated: agyModelCache.authenticated, models: agyModelCache.models };
  }

  const binary = getAgyBinaryPath();
  try {
    const modelsOutput = execSync(`"${binary}" models`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 8000,
    });
    const models = parseAgyModelsOutput(modelsOutput);
    agyModelCache = { authenticated: true, models, at: Date.now() };
    return { authenticated: true, models };
  } catch {
    agyModelCache = { authenticated: false, models: [], at: Date.now() };
    return { authenticated: false, models: [] };
  }
}

/**
 * Validate a configured model ID against the currently authenticated `agy models` list.
 * Returns `preferredModel` only if it is available on the active OAuth account; otherwise
 * falls back to `undefined` so `agy` safely uses its account default instead of failing.
 */
export async function resolveValidAgyModel(preferredModel?: string | null): Promise<string | undefined> {
  const candidate = preferredModel?.trim();
  if (!candidate) return undefined;

  const { authenticated, models } = await getAvailableAgyModels(false);
  if (!authenticated || models.length === 0) {
    return undefined;
  }

  if (models.some((m) => m.id === candidate)) {
    return candidate;
  }

  console.warn(
    `[agy] Configured model "${candidate}" is not in active agy models (${models.map((m) => m.id).join(', ')}); using CLI default.`,
  );
  return undefined;
}

/**
 * Check Antigravity CLI installation and OAuth status.
 */
export async function getAgyStatus(): Promise<AgyStatusResult> {
  const binary = getAgyBinaryPath();

  let installed = false;
  let version: string | null = null;
  let authenticated = false;
  let models: AgyModelItem[] = [];
  let selectedModel = '';

  try {
    const verOutput = execSync(`"${binary}" --version`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 8000,
    }).trim();
    if (verOutput) {
      installed = true;
      version = verOutput;
    }
  } catch {
    installed = false;
  }

  if (installed) {
    const res = await getAvailableAgyModels(true);
    authenticated = res.authenticated;
    models = res.models;
    if (models.length > 0) {
      selectedModel = models[0].id;
    }
  }

  return {
    installed,
    version,
    authenticated,
    selectedModel,
    models,
    binaryPath: installed ? binary : null,
  };
}

const AGY_USAGE_CACHE_TTL_MS = 60_000;
let agyUsageCache: { result: AgyUsageResult; at: number } | null = null;

export function clearAgyUsageCache(): void {
  agyUsageCache = null;
}

function formatResetTimeId(iso: string | null): string {
  if (!iso) return 'waktu reset berikutnya';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }) + ' WIB';
  } catch {
    return iso;
  }
}

/**
 * Inspect Antigravity CLI account quota (`agy usage --json`) asynchronously with 8s timeout.
 */
export async function getAgyUsage(force = false): Promise<AgyUsageResult> {
  if (!force && agyUsageCache && Date.now() - agyUsageCache.at < AGY_USAGE_CACHE_TTL_MS) {
    return agyUsageCache.result;
  }

  const binary = getAgyBinaryPath();
  const checkedAt = new Date().toISOString();
  try {
    const { stdout } = await execFileAsync(binary, ['usage', '--json'], {
      encoding: 'utf-8',
      windowsHide: true,
      timeout: 8000,
    });
    const parsed = JSON.parse(stdout.trim()) as {
      status?: string;
      command?: {
        data?: {
          groups?: Array<{
            buckets?: Array<{
              id?: string;
              name?: string;
              window?: string;
              remaining_fraction?: number;
              reset_time?: string;
              description?: string;
            }>;
          }>;
        };
      };
    };

    const rawBuckets = parsed?.command?.data?.groups?.flatMap((g) => g.buckets ?? []) ?? [];
    const buckets: AgyUsageBucket[] = rawBuckets
      .filter((b) => typeof b.remaining_fraction === 'number')
      .map((b) => {
        const frac = Math.max(0, Math.min(1, Number(b.remaining_fraction)));
        return {
          id: String(b.id || b.window || 'bucket'),
          name: String(b.name || b.window || 'Quota'),
          window: String(b.window || ''),
          remainingFraction: frac,
          remainingPct: Math.round(frac * 100),
          resetTime: b.reset_time ? String(b.reset_time) : null,
          description: String(b.description || ''),
        };
      });

    if (buckets.length === 0) {
      const emptyRes: AgyUsageResult = {
        available: false,
        buckets: [],
        fiveHourPct: null,
        weeklyPct: null,
        minRemainingPct: null,
        isExhausted: false,
        isFullScanBlocked: false,
        isLow: false,
        exhaustedMessage: null,
        fullScanBlockedMessage: null,
        warningMessage: null,
        checkedAt,
      };
      agyUsageCache = { result: emptyRes, at: Date.now() };
      return emptyRes;
    }

    const fiveHour = buckets.find((b) => b.window === '5h' || b.id.includes('5h'));
    const weekly = buckets.find((b) => b.window === 'weekly' || b.id.includes('weekly'));
    const minBucket = [...buckets].sort((a, b) => a.remainingFraction - b.remainingFraction)[0];

    const isExhausted = minBucket.remainingFraction <= AGY_REGION_BLOCK_FRACTION;
    const isFullScanBlocked = minBucket.remainingFraction <= AGY_FULL_BLOCK_FRACTION;
    const isLow = !isExhausted && minBucket.remainingFraction <= AGY_LOW_WARN_FRACTION;

    const resetStr = formatResetTimeId(minBucket.resetTime);
    const exhaustedMessage = isExhausted
      ? `Kuota Antigravity CLI hampir habis (${minBucket.name}: ${minBucket.remainingPct}% <= 2%). Semua scan dikunci untuk menghindari limit/abuse — reset pada ${resetStr}.`
      : null;

    const fullScanBlockedMessage = isExhausted
      ? exhaustedMessage
      : isFullScanBlocked
      ? `Kuota Antigravity CLI sisa ${minBucket.remainingPct}% (${minBucket.name}, reset ${resetStr}). Full Scan & Scan Legend dikunci pada <= 5% — gunakan Region Screenshot (maks. 2 kotak) sampai kuota reset.`
      : null;

    const warningMessage = isLow
      ? `Peringatan: Kuota Antigravity CLI menipis (${minBucket.name}: ${minBucket.remainingPct}%, reset ${resetStr}). Utamakan Region Screenshot agar hemat kuota.`
      : null;

    const result: AgyUsageResult = {
      available: true,
      buckets,
      fiveHourPct: fiveHour ? fiveHour.remainingPct : null,
      weeklyPct: weekly ? weekly.remainingPct : null,
      minRemainingPct: minBucket.remainingPct,
      isExhausted,
      isFullScanBlocked,
      isLow,
      exhaustedMessage,
      fullScanBlockedMessage,
      warningMessage,
      checkedAt,
    };
    agyUsageCache = { result, at: Date.now() };
    return result;
  } catch {
    const fallback: AgyUsageResult = {
      available: false,
      buckets: [],
      fiveHourPct: null,
      weeklyPct: null,
      minRemainingPct: null,
      isExhausted: false,
      isFullScanBlocked: false,
      isLow: false,
      exhaustedMessage: null,
      fullScanBlockedMessage: null,
      warningMessage: null,
      checkedAt,
    };
    agyUsageCache = { result: fallback, at: Date.now() };
    return fallback;
  }
}

export function classifyAgyFatalError(rawText: string): AgyFatalError | null {
  const text = rawText.trim();
  if (!text) return null;
  if (/(?:quota|resource[_\s-]*exhausted|usage limit|weekly limit|five[- ]?hour limit|limit exceeded|out of quota|credit exhausted|allowance)/i.test(text)) {
    clearAgyUsageCache();
    return new AgyFatalError(
      'QUOTA_EXCEEDED',
      `Kuota Antigravity CLI habis / melebihi batas pemakaian (${text.slice(0, 220)}). Tunggu reset kuota atau login dengan akun Google lain.`,
    );
  }
  if (/(?:\b429\b|rate[_\s-]*limit|too many requests)/i.test(text)) {
    clearAgyUsageCache();
    return new AgyFatalError(
      'RATE_LIMITED',
      `Antigravity CLI terkena rate limit (429): ${text.slice(0, 220)}. Beri jeda beberapa menit sebelum scan ulang.`,
    );
  }
  if (/(?:unauthenticated|not authenticated|not logged in|login required|unauthorized|\b401\b|invalid credentials)/i.test(text)) {
    return new AgyFatalError(
      'AUTH_EXPIRED',
      `Sesi login Antigravity CLI belum aktif / kedaluwarsa. Jalankan "agy" untuk login ulang dengan Akun Google.`,
    );
  }
  if (/invalid model selection/i.test(text)) {
    return new AgyFatalError('INVALID_MODEL', text.slice(0, 240));
  }
  if (/\bENOENT\b/i.test(text)) {
    return new AgyFatalError(
      'BINARY_MISSING',
      'Antigravity CLI (agy) tidak ditemukan di sistem. Pastikan agy sudah terpasang.',
    );
  }
  return null;
}

/**
 * Execute prompt via headless agy CLI session with live streaming & log files.
 */
export async function runAntigravityHeadless(
  opts: AntigravityPromptOptions
): Promise<AntigravityResponse> {
  const {
    prompt,
    effort = 'low',
    model,
    timeoutMs = 180_000,
    cwd = process.cwd(),
    logLabel = 'detection',
    signal,
  } = opts;

  if (signal?.aborted) {
    return Promise.reject(new AgyCancelledError());
  }

  const logsDir = path.resolve(cwd, 'storage', 'logs');
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const uniqueSuffix = Math.random().toString(36).slice(2, 6);
  const logFilePath = path.join(logsDir, `agy-${logLabel}-${timestamp}-${uniqueSuffix}.log`);
  const latestLogPath = path.join(logsDir, 'agy-latest.log');

  const trimmedModel = model?.trim() || undefined;
  const embeddedEffortMatch = trimmedModel?.match(/-(low|medium|high|xhigh|max)$/i);
  const effectiveEffortLabel = embeddedEffortMatch
    ? `${embeddedEffortMatch[1].toLowerCase()} (from model)`
    : effort;

  const logHeader = `=== ANTIGRAVITY HEADLESS EXECUTION ===\nTimestamp: ${new Date().toISOString()}\nModel: ${trimmedModel || 'default'}\nEffort: ${effectiveEffortLabel}\nPrompt:\n${prompt}\n======================================\n\n`;
  fs.writeFileSync(logFilePath, logHeader, 'utf-8');
  fs.writeFileSync(latestLogPath, logHeader, 'utf-8');

  console.log(`[agy] Spawning process (model: ${trimmedModel || 'default'}, effort: ${effectiveEffortLabel})...`);
  console.log(`[agy] Logging to: ${logFilePath}`);

  return new Promise((resolve, reject) => {
    const args: string[] = [
      '--dangerously-skip-permissions',
      '--output-format',
      'json',
    ];

    if (trimmedModel) {
      args.push(`--model=${trimmedModel}`);
    }
    // Models with embedded effort suffix (e.g. gemini-4-hydrogen-medium) reject
    // an explicit --effort flag if it differs; only pass --effort when needed.
    if (!embeddedEffortMatch) {
      args.push(`--effort=${effort}`);
    }

    const agyBin = getAgyBinaryPath();
    const child = spawn(agyBin, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
      },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanupSignal = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const failOnce = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupSignal();
      reject(err);
    };

    const resolveOnce = (val: AntigravityResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupSignal();
      resolve(val);
    };

    // Pipe the prompt cleanly via standard input (guard EPIPE if child exits immediately)
    child.stdin.on('error', () => {});
    try {
      child.stdin.write(prompt);
      child.stdin.end();
    } catch {}

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString();
      stdout += str;
      fs.appendFileSync(logFilePath, str);
      fs.appendFileSync(latestLogPath, str);
    });

    child.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      stderr += str;
      fs.appendFileSync(logFilePath, `[STDERR] ${str}`);
      fs.appendFileSync(latestLogPath, `[STDERR] ${str}`);
      // Stream live progress indicator to terminal
      process.stdout.write(`\x1b[36m[agy-live]\x1b[0m ${str}`);
    });

    const onAbort = () => {
      const cancelMsg = 'Antigravity Headless cancelled by user';
      fs.appendFileSync(logFilePath, `\n[CANCELLED] ${cancelMsg}\n`);
      fs.appendFileSync(latestLogPath, `\n[CANCELLED] ${cancelMsg}\n`);
      killChildProcessTree(child.pid);
      try { child.kill('SIGTERM'); } catch {}
      failOnce(new AgyCancelledError(cancelMsg));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      const timeoutErr = `Antigravity Headless timed out after ${timeoutMs}ms`;
      fs.appendFileSync(logFilePath, `\n[ERROR] ${timeoutErr}\n`);
      fs.appendFileSync(latestLogPath, `\n[ERROR] ${timeoutErr}\n`);
      killChildProcessTree(child.pid);
      try { child.kill('SIGTERM'); } catch {}
      failOnce(new Error(timeoutErr));
    }, timeoutMs);

    child.on('close', (code) => {
      if (settled) return;
      clearTimeout(timer);
      cleanupSignal();

      const closeMsg = `\n[PROCESS CLOSED] Exit code: ${code}\n`;
      fs.appendFileSync(logFilePath, closeMsg);
      fs.appendFileSync(latestLogPath, closeMsg);

      if (code !== 0 && !stdout.trim()) {
        const errMsg = `Antigravity CLI exited with code ${code}. Stderr: ${stderr.slice(0, 500)}`;
        console.error(`[agy] ${errMsg}`);
        return failOnce(classifyAgyFatalError(`${errMsg}\n${stderr}`) ?? new Error(errMsg));
      }

      try {
        const rawJson = JSON.parse(stdout.trim());
        const responseText = rawJson.response || '';

        if (rawJson.status === 'ERROR' || (code !== 0 && rawJson.error)) {
          const cliErr = String(
            rawJson.error || stderr.trim() || `Antigravity CLI returned status=${rawJson.status} (exit=${code})`,
          );
          console.error(`[agy] Failed: ${cliErr}`);
          return failOnce(classifyAgyFatalError(`${cliErr}\n${stderr}`) ?? new Error(cliErr));
        }

        let parsedJson: unknown = null;
        try {
          const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
          const candidate = (jsonMatch ? jsonMatch[1] : responseText).trim();
          parsedJson = JSON.parse(candidate);
        } catch {
          // Plain text response
        }

        console.log(`[agy] Completed successfully in ${rawJson.duration_seconds || 0}s`);

        resolveOnce({
          conversationId: rawJson.conversation_id || '',
          status: rawJson.status === 'SUCCESS' ? 'SUCCESS' : 'ERROR',
          rawResponse: responseText,
          parsedJson,
          durationSeconds: rawJson.duration_seconds || 0,
          logFilePath,
          usage: rawJson.usage
            ? {
                inputTokens: rawJson.usage.input_tokens || 0,
                outputTokens: rawJson.usage.output_tokens || 0,
                totalTokens: rawJson.usage.total_tokens || 0,
              }
            : undefined,
        });
      } catch (err) {
        const parseErr = `Failed to parse Antigravity CLI output: ${err instanceof Error ? err.message : String(err)}. Raw: ${stdout.slice(0, 500)}`;
        console.error(`[agy] ${parseErr}`);
        failOnce(new Error(parseErr));
      }
    });

    child.on('error', (err) => {
      const spawnErr = `Failed to start Antigravity process: ${err.message}`;
      console.error(`[agy] ${spawnErr}`);
      fs.appendFileSync(logFilePath, `\n[SPAWN ERROR] ${spawnErr}\n`);
      fs.appendFileSync(latestLogPath, `\n[SPAWN ERROR] ${spawnErr}\n`);
      failOnce(classifyAgyFatalError(spawnErr) ?? new Error(spawnErr));
    });
  });
}
