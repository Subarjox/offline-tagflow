import type { Pool, PoolClient } from 'pg';
import db from '@/lib/db';

export const MAX_TAGS_PER_PROJECT = 3;

export async function ensureProjectTagsSchema(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  if (g.__tagflowProjectTagsSchemaEnsured) return;
  if (g.__tagflowProjectTagsSchemaPromise) {
    await (g.__tagflowProjectTagsSchemaPromise as Promise<void>);
    return;
  }

  const task = (async () => {
    try {
      await db.query(`
        CREATE TABLE IF NOT EXISTS project_tags (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name TEXT NOT NULL,
          color TEXT,
          created_by UUID REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_project_tags_name_lower
          ON project_tags (LOWER(BTRIM(name)));
        CREATE TABLE IF NOT EXISTS project_tag_links (
          project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          tag_id UUID NOT NULL REFERENCES project_tags(id) ON DELETE CASCADE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (project_id, tag_id)
        );
        CREATE INDEX IF NOT EXISTS idx_project_tag_links_tag_id
          ON project_tag_links(tag_id);
      `);
      g.__tagflowProjectTagsSchemaEnsured = true;
    } catch (err) {
      console.warn('[project-tags] Failed to ensure schema:', err instanceof Error ? err.message : err);
    } finally {
      g.__tagflowProjectTagsSchemaPromise = undefined;
    }
  })();

  g.__tagflowProjectTagsSchemaPromise = task;
  await task;
}

export interface ProjectTag {
  id: string;
  name: string;
  color?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseTagIdsInput(raw: unknown): { ok: true; tagIds: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'tag_ids must be an array' };
  }
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!UUID_RE.test(trimmed)) {
      return { ok: false, error: 'Invalid tag id format' };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      deduped.push(trimmed);
    }
  }
  if (deduped.length > MAX_TAGS_PER_PROJECT) {
    return { ok: false, error: `Maksimal ${MAX_TAGS_PER_PROJECT} tag per project` };
  }
  return { ok: true, tagIds: deduped };
}

export async function syncProjectTags(
  client: Pool | PoolClient,
  projectId: string,
  tagIds: string[]
): Promise<ProjectTag[]> {
  await client.query('DELETE FROM project_tag_links WHERE project_id = $1', [projectId]);

  if (tagIds.length > 0) {
    await client.query(
      `INSERT INTO project_tag_links (project_id, tag_id)
       SELECT $1, t.id
       FROM project_tags t
       WHERE t.id = ANY($2::uuid[])
       ON CONFLICT DO NOTHING`,
      [projectId, tagIds]
    );
  }

  return fetchProjectTags(client, projectId);
}

export async function fetchProjectTags(
  client: Pool | PoolClient,
  projectId: string
): Promise<ProjectTag[]> {
  const res = await client.query(
    `SELECT t.id, t.name, t.color
     FROM project_tag_links ptl
     JOIN project_tags t ON t.id = ptl.tag_id
     WHERE ptl.project_id = $1
     ORDER BY LOWER(t.name) ASC`,
    [projectId]
  );
  return res.rows;
}
