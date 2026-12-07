import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { ensureProjectTagsSchema } from '@/lib/project-tags';

export async function GET() {
  try {
    await ensureProjectTagsSchema();
    const res = await db.query(
      `SELECT id, name, color, created_at
       FROM project_tags
       ORDER BY LOWER(name) ASC`
    );
    return NextResponse.json(res.rows);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[project-tags GET]', msg);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureProjectTagsSchema();
    const user = await getCurrentUser(request);
    const body = await request.json();
    const rawName = typeof body.name === 'string' ? body.name.trim() : '';
    const color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : null;

    if (!rawName) {
      return NextResponse.json({ error: 'Nama tag wajib diisi' }, { status: 400 });
    }
    if (rawName.length > 40) {
      return NextResponse.json({ error: 'Nama tag maksimal 40 karakter' }, { status: 400 });
    }

    const existing = await db.query(
      `SELECT id, name, color, created_at
       FROM project_tags
       WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1))
       LIMIT 1`,
      [rawName]
    );
    if (existing.rows.length > 0) {
      return NextResponse.json(existing.rows[0], { status: 200 });
    }

    try {
      const inserted = await db.query(
        `INSERT INTO project_tags (name, color, created_by)
         VALUES ($1, $2, $3)
         RETURNING id, name, color, created_at`,
        [rawName, color, user?.id ?? null]
      );
      return NextResponse.json(inserted.rows[0], { status: 201 });
    } catch (insertErr: unknown) {
      // Concurrent create race: return the existing tag if unique index hit
      if ((insertErr as { code?: string })?.code === '23505') {
        const retry = await db.query(
          `SELECT id, name, color, created_at
           FROM project_tags
           WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1))
           LIMIT 1`,
          [rawName]
        );
        if (retry.rows.length > 0) {
          return NextResponse.json(retry.rows[0], { status: 200 });
        }
      }
      throw insertErr;
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[project-tags POST]', msg);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
