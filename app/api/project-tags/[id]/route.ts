import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { ensureProjectTagsSchema } from '@/lib/project-tags';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid tag id' }, { status: 400 });
  }

  try {
    await ensureProjectTagsSchema();
    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Silakan login terlebih dahulu' }, { status: 401 });
    }

    const body = await request.json();
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return NextResponse.json({ error: 'Nama tag wajib diisi' }, { status: 400 });
    }
    if (name.length > 40) {
      return NextResponse.json({ error: 'Nama tag maksimal 40 karakter' }, { status: 400 });
    }

    const existing = await db.query('SELECT id FROM project_tags WHERE id = $1', [id]);
    if (existing.rows.length === 0) {
      return NextResponse.json({ error: 'Tag tidak ditemukan' }, { status: 404 });
    }

    const duplicate = await db.query(
      `SELECT id FROM project_tags
       WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1)) AND id <> $2
       LIMIT 1`,
      [name, id]
    );
    if (duplicate.rows.length > 0) {
      return NextResponse.json({ error: `Nama tag "${name}" sudah ada` }, { status: 409 });
    }

    const updated = await db.query(
      `UPDATE project_tags
       SET name = $1
       WHERE id = $2
       RETURNING id, name, color, created_at`,
      [name, id]
    );

    return NextResponse.json(updated.rows[0]);
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === '23505') {
      return NextResponse.json({ error: 'Nama tag sudah digunakan' }, { status: 409 });
    }
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[project-tags/[id] PATCH]', msg);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid tag id' }, { status: 400 });
  }

  try {
    await ensureProjectTagsSchema();
    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Silakan login terlebih dahulu' }, { status: 401 });
    }

    const deleted = await db.query(
      'DELETE FROM project_tags WHERE id = $1 RETURNING id, name',
      [id]
    );
    if (deleted.rows.length === 0) {
      return NextResponse.json({ error: 'Tag tidak ditemukan' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, id: deleted.rows[0].id, name: deleted.rows[0].name });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[project-tags/[id] DELETE]', msg);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
