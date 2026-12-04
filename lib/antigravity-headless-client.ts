/**
 * Antigravity Headless Client
 *
 * Bridge to invoke Antigravity CLI (`agy`) headlessly via Node.js child_process.
 * Now equipped with live console streaming, persistent disk logging, and execution audit.
 */
import { spawn, execSync } from 'child_process';
import path from 'path';
import fs from 'fs';

export class AgyCancelledError extends Error {
  constructor(message = 'Antigravity Headless cancelled by user') {
    super(message);
    this.name = 'AgyCancelledError';
  }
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

    // Pipe the prompt cleanly via standard input
    child.stdin.write(prompt);
    child.stdin.end();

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
        return failOnce(new Error(errMsg));
      }

      try {
        const rawJson = JSON.parse(stdout.trim());
        const responseText = rawJson.response || '';

        if (rawJson.status === 'ERROR' || (code !== 0 && rawJson.error)) {
          const cliErr = String(
            rawJson.error || stderr.trim() || `Antigravity CLI returned status=${rawJson.status} (exit=${code})`,
          );
          console.error(`[agy] Failed: ${cliErr}`);
          return failOnce(new Error(cliErr));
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
      failOnce(new Error(spawnErr));
    });
  });
}
