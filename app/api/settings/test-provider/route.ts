import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { normalizeProvider, VALID_AI_PROVIDERS } from '@/lib/ai-config';
import { testVisionProviderConnection } from '@/lib/ai-providers';

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await req.json()) as {
      provider?: string;
      apiKey?: string;
      model?: string;
      baseUrl?: string;
    };

    const rawProvider = String(body.provider || '').trim().toLowerCase();
    if (!(VALID_AI_PROVIDERS as readonly string[]).includes(rawProvider)) {
      return NextResponse.json({ error: 'Provider tidak valid' }, { status: 400 });
    }

    const result = await testVisionProviderConnection({
      provider: normalizeProvider(rawProvider),
      apiKey: body.apiKey,
      model: body.model,
      baseUrl: body.baseUrl,
    });

    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal menguji koneksi provider AI';
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
