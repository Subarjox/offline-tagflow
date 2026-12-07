/**
 * In-Process Task Queue for Offline-Tagflow
 *
 * Dispatches P&ID detection jobs directly to the Antigravity Headless Runner.
 * Fully asynchronous, zero Docker, zero Redis server required.
 */
import PQueue from 'p-queue';
import db from '@/lib/db';
import { runAgyDetectionJob } from '@/lib/agy-detection-runner';

export interface CustomRegionBox {
  x: number;
  y: number;
  width: number;
  height: number;
  page?: number;
  label?: string;
}

export const detectionQueue: PQueue =
  (globalThis as Record<string, unknown>).__tagflowDetectionQueue as PQueue ||
  new PQueue({ concurrency: 1 });
(globalThis as Record<string, unknown>).__tagflowDetectionQueue = detectionQueue;

const jobControllers: Map<string, AbortController> =
  (globalThis as Record<string, unknown>).__tagflowJobControllers as Map<string, AbortController> ||
  new Map<string, AbortController>();
(globalThis as Record<string, unknown>).__tagflowJobControllers = jobControllers;

const cancelledJobs: Set<string> =
  (globalThis as Record<string, unknown>).__tagflowCancelledJobs as Set<string> ||
  new Set<string>();
(globalThis as Record<string, unknown>).__tagflowCancelledJobs = cancelledJobs;

export function cancelQueuedOrRunningJob(jobId: string): boolean {
  cancelledJobs.add(jobId);
  const controller = jobControllers.get(jobId);
  if (controller) {
    controller.abort();
    return true;
  }
  return false;
}

export const STALE_PROCESSING_HEARTBEAT_MINUTES = 12;
export const STALE_QUEUED_MINUTES = 15;

export async function ensureDetectionJobHeartbeatColumn(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  if (g.__tagflowHeartbeatColEnsured) return;
  try {
    await db.query('ALTER TABLE detection_jobs ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ');
    g.__tagflowHeartbeatColEnsured = true;
  } catch (err) {
    console.warn('[queue] Failed to ensure heartbeat_at column:', err instanceof Error ? err.message : err);
  }
}

/**
 * Safely expire only genuinely abandoned jobs whose heartbeat has been silent for >= 12 minutes
 * (or QUEUED jobs untouched for >= 15 minutes) AND that are not active in this process's queue.
 */
export async function expireStaleDetectionJobs(): Promise<number> {
  await ensureDetectionJobHeartbeatColumn();
  const activeLocalIds = Array.from(jobControllers.keys());
  const res = await db.query(
    `UPDATE detection_jobs
     SET status = 'FAILED',
         completed_at = NOW(),
         error_detail = CASE
           WHEN status = 'QUEUED' THEN 'Antrean job terhenti melewati batas waktu (>15 menit tanpa eksekusi, kemungkinan server restart).'
           ELSE 'Job terhenti karena tidak ada heartbeat selama >12 menit (kemungkinan server restart/crash).'
         END
     WHERE (
       (status = 'PROCESSING' AND COALESCE(heartbeat_at, started_at, created_at) < NOW() - INTERVAL '12 minutes')
       OR
       (status = 'QUEUED' AND COALESCE(heartbeat_at, created_at) < NOW() - INTERVAL '15 minutes')
     )
     AND ($1::uuid[] IS NULL OR NOT (id = ANY($1::uuid[])))`,
    [activeLocalIds.length > 0 ? activeLocalIds : null],
  );
  return res.rowCount ?? 0;
}

export async function enqueueDetectionJob(
  jobId: string,
  _legendId: string | null,
  _legendIds?: string[] | null,
  _detectionMode?: 'full' | 'flow' | 'both',
  customRegions?: CustomRegionBox[],
): Promise<boolean> {
  try {
    await ensureDetectionJobHeartbeatColumn();
    await db.query("UPDATE detection_jobs SET status='QUEUED', heartbeat_at=NOW() WHERE id=$1", [jobId]);
    const controller = new AbortController();
    jobControllers.set(jobId, controller);

    // Dispatch directly to in-process queue
    detectionQueue.add(async () => {
      if (cancelledJobs.has(jobId) || controller.signal.aborted) {
        cancelledJobs.delete(jobId);
        jobControllers.delete(jobId);
        console.log(`[in-process-queue] Skipping cancelled detection job ${jobId}.`);
        return;
      }
      try {
        console.log(`[in-process-queue] Executing detection job ${jobId} via AGY Headless Runner...`);
        await runAgyDetectionJob(jobId, {
          ...(customRegions && customRegions.length > 0 ? { customRegions } : {}),
          signal: controller.signal,
        });
      } finally {
        jobControllers.delete(jobId);
        cancelledJobs.delete(jobId);
      }
    });

    return true;
  } catch (err) {
    console.error('[queue] Failed to enqueue job:', err);
    jobControllers.delete(jobId);
    cancelledJobs.delete(jobId);
    await db.query("UPDATE detection_jobs SET status='PENDING' WHERE id=$1", [jobId]);
    return false;
  }
}

export function getQueueStatus() {
  return {
    size: detectionQueue.size,
    pending: detectionQueue.pending,
    isPaused: detectionQueue.isPaused,
  };
}
