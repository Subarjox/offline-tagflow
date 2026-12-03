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

export const detectionQueue = new PQueue({ concurrency: 1 });

export async function enqueueDetectionJob(
  jobId: string,
  _legendId: string | null,
  _legendIds?: string[] | null,
  _detectionMode?: 'full' | 'flow' | 'both',
  customRegions?: CustomRegionBox[],
): Promise<boolean> {
  try {
    await db.query("UPDATE detection_jobs SET status='QUEUED' WHERE id=$1", [jobId]);

    // Dispatch directly to in-process queue
    detectionQueue.add(async () => {
      console.log(`[in-process-queue] Executing detection job ${jobId} via AGY Headless Runner...`);
      await runAgyDetectionJob(jobId, customRegions && customRegions.length > 0 ? { customRegions } : undefined);
    });

    return true;
  } catch (err) {
    console.error('[queue] Failed to enqueue job:', err);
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
