import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';

const execFileAsync = promisify(execFile);

export const GITHUB_OWNER = 'Subarjox';
export const GITHUB_REPO = 'offline-tagflow';
export const GITHUB_BRANCH = 'main';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}.git`;

export interface SystemVersionStatus {
  localVersion: string;
  localCommit: string | null;
  localCommitShort: string | null;
  remoteVersion: string | null;
  remoteCommit: string | null;
  remoteCommitShort: string | null;
  remoteCommitMessage: string | null;
  remoteCommitDate: string | null;
  isGitRepo: boolean;
  hasLocalChanges: boolean;
  updateAvailable: boolean;
  localAhead: boolean;
  checkedAt: string;
  checkError: string | null;
}

const CACHE_TTL_MS = 5 * 60_000;
let versionCache: { data: SystemVersionStatus; at: number } | null = null;

export function clearVersionCache(): void {
  versionCache = null;
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

async function runGit(args: string[], cwd: string, timeoutMs = 5000): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      encoding: 'utf-8',
      windowsHide: true,
      timeout: timeoutMs,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function isCommitAncestorOfHead(commitSha: string, cwd: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['merge-base', '--is-ancestor', commitSha, 'HEAD'], {
      cwd,
      windowsHide: true,
      timeout: 4000,
    });
    return true;
  } catch {
    return false;
  }
}

export async function getSystemVersionStatus(force = false): Promise<SystemVersionStatus> {
  if (!force && versionCache && Date.now() - versionCache.at < CACHE_TTL_MS) {
    return versionCache.data;
  }

  const cwd = process.cwd();
  const checkedAt = new Date().toISOString();

  let localVersion = '0.0.1';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf-8')) as { version?: string };
    if (pkg.version) localVersion = pkg.version.trim();
  } catch {
    // fallback
  }

  const isGitRepo = fs.existsSync(path.join(cwd, '.git'));
  let localCommit: string | null = null;
  let hasLocalChanges = false;
  if (isGitRepo) {
    localCommit = await runGit(['rev-parse', 'HEAD'], cwd);
    const statusOut = await runGit(['status', '--porcelain'], cwd);
    hasLocalChanges = Boolean(statusOut && statusOut.length > 0);
  }

  let remoteVersion: string | null = null;
  let remoteCommit: string | null = null;
  let remoteCommitMessage: string | null = null;
  let remoteCommitDate: string | null = null;
  let checkError: string | null = null;

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Offline-Tagflow-Updater',
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }

    const commitRes = await fetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/commits/${GITHUB_BRANCH}`,
      {
        headers,
        signal: AbortSignal.timeout(5000),
        cache: 'no-store',
      },
    );

    if (commitRes.ok) {
      const cJson = (await commitRes.json()) as {
        sha?: string;
        commit?: { message?: string; author?: { date?: string } };
      };
      if (cJson.sha) remoteCommit = cJson.sha.trim();
      if (cJson.commit?.message) remoteCommitMessage = cJson.commit.message.split('\n')[0].trim();
      if (cJson.commit?.author?.date) remoteCommitDate = cJson.commit.author.date;
    }

    // Fetch package.json at the exact remote commit SHA when available to bypass
    // raw.githubusercontent.com's branch CDN edge cache (~5 min staleness after push).
    const pkgRef = remoteCommit || GITHUB_BRANCH;
    const pkgRes = await fetch(
      `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${pkgRef}/package.json`,
      {
        headers: { 'User-Agent': 'Offline-Tagflow-Updater' },
        signal: AbortSignal.timeout(5000),
        cache: 'no-store',
      },
    );

    if (pkgRes.ok) {
      const pJson = (await pkgRes.json()) as { version?: string };
      if (pJson.version) remoteVersion = pJson.version.trim();
    }
  } catch (err) {
    checkError = err instanceof Error ? err.message : String(err);
  }

  // Fallback to git ls-remote if GitHub REST API failed (e.g. rate limit or offline/private credential)
  if (!remoteCommit && isGitRepo) {
    const lsOut = await runGit(['ls-remote', GITHUB_REPO_URL, `refs/heads/${GITHUB_BRANCH}`], cwd, 6000);
    if (lsOut) {
      const sha = lsOut.split(/\s+/)[0]?.trim();
      if (sha && /^[0-9a-f]{40}$/i.test(sha)) {
        remoteCommit = sha;
        checkError = null;
      }
    }
  }

  if (!remoteCommit && !remoteVersion && !checkError) {
    checkError = 'Tidak dapat terhubung ke GitHub untuk memeriksa versi terbaru.';
  }

  let localAhead = false;
  let updateAvailable = false;

  const semverHigher = Boolean(remoteVersion && compareSemver(remoteVersion, localVersion) > 0);
  if (semverHigher) {
    updateAvailable = true;
  } else if (remoteCommit && localCommit && remoteCommit !== localCommit) {
    const remoteAlreadyInLocal = isGitRepo ? await isCommitAncestorOfHead(remoteCommit, cwd) : false;
    if (remoteAlreadyInLocal) {
      localAhead = true;
    } else {
      updateAvailable = true;
    }
  } else if (remoteVersion && compareSemver(remoteVersion, localVersion) !== 0 && !isGitRepo) {
    updateAvailable = compareSemver(remoteVersion, localVersion) > 0;
  }

  const data: SystemVersionStatus = {
    localVersion,
    localCommit,
    localCommitShort: localCommit ? localCommit.slice(0, 7) : null,
    remoteVersion,
    remoteCommit,
    remoteCommitShort: remoteCommit ? remoteCommit.slice(0, 7) : null,
    remoteCommitMessage,
    remoteCommitDate,
    isGitRepo,
    hasLocalChanges,
    updateAvailable,
    localAhead,
    checkedAt,
    checkError,
  };

  versionCache = { data, at: Date.now() };
  return data;
}
