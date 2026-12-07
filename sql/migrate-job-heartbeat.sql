-- Migration: add heartbeat_at to detection_jobs for safe zombie job recovery (12 min window)
ALTER TABLE detection_jobs
  ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_detection_jobs_active_heartbeat
  ON detection_jobs(status, heartbeat_at, started_at)
  WHERE status IN ('PROCESSING', 'QUEUED');
