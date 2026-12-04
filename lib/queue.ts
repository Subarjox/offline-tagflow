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

export async function enqueueDetectionJob(
  jobId: string,
  _legendId: string | null,
  _legendIds?: string[] | null,
  _detectionMode?: 'full' | 'flow' | 'both',
  customRegions?: CustomRegionBox[],
): Promise<boolean> {
  try {
    await db.query("UPDATE detection_jobs SET status='QUEUED' WHERE id=$1", [jobId]);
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
