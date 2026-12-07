import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { getTuning } from '@/lib/tuning';
import { getAiConfig, getActiveApiKey } from '@/lib/ai-config';
import { getAgyUsage } from '@/lib/antigravity-headless-client';

interface DeepSeekBalanceInfo {
  currency?: string;
  total_balance?: string;
  granted_balance?: string;
  topped_up_balance?: string;
}

async function getDeepSeekQuota(apiKey: string) {
  const { deepseekBaseUrl, listTimeoutMs } = (await getTuning()).model;
  try {
    const res = await fetch(`${deepseekBaseUrl}/user/balance`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(listTimeoutMs),
    });
    if (res.ok) {
      const balData = (await res.json()) as {
        is_available?: boolean;
        balance_infos?: DeepSeekBalanceInfo[];
      };
      if (balData && balData.is_available !== undefined) {
        const infos = Array.isArray(balData.balance_infos) ? balData.balance_infos : [];
        const usdInfo = infos.find((b) => String(b.currency).toUpperCase() === 'USD');
        const activeInfo =
          infos.find((b) => parseFloat(String(b.total_balance || '0')) > 0) ||
          usdInfo ||
          infos[0];

        return {
          balance: activeInfo?.total_balance || '0.00',
          granted: activeInfo?.granted_balance || '0.00',
          toppedUp: activeInfo?.topped_up_balance || '0.00',
          currency: activeInfo?.currency || 'USD',
          usdBalance: usdInfo?.total_balance ?? null,
          isAvailable: Boolean(balData.is_available),
          balances: infos,
        };
      }
    }
  } catch {}
  return null;
}

export async function GET(req: NextRequest) {
  try {
    const force = req.nextUrl.searchParams.get('force') === 'true';
    const aiCfg = await getAiConfig({ force });
    const provider = aiCfg.provider;

    let data: Record<string, unknown> | null = null;
    let message = `Active provider: ${provider}.`;

    if (provider === 'agy_headless') {
      const agyUsage = await getAgyUsage(force);
      data = { agyUsage };
      message = agyUsage.fullScanBlockedMessage || agyUsage.warningMessage || '';
    } else if (provider === 'deepseek' && aiCfg.deepseekKey) {
      const ds = await getDeepSeekQuota(aiCfg.deepseekKey);
      data = ds;
      if (!ds) {
        message = 'Tidak dapat mengambil saldo DeepSeek.';
      } else if (!ds.isAvailable || parseFloat(String(ds.balance || '0')) <= 0) {
        message = `Saldo DeepSeek habis (${ds.balance} ${ds.currency}). Top up dulu sebelum scan P&ID.`;
      } else {
        message = '';
      }
    } else if (provider === 'gemini') {
      message = aiCfg.geminiKey
        ? 'Gemini API Key aktif (kuota dipantau lewat Google AI Studio / Cloud Console).'
        : 'Gemini API Key belum diisi di Settings.';
    } else if (provider === 'openai') {
      message = aiCfg.openaiKey
        ? 'OpenAI-Compatible API Key aktif.'
        : 'OpenAI-Compatible API Key belum diisi di Settings.';
    } else if (provider === 'anthropic') {
      message = aiCfg.anthropicKey
        ? 'Anthropic API Key aktif.'
        : 'Anthropic API Key belum diisi di Settings.';
    } else if (!getActiveApiKey(aiCfg)) {
      message = `API Key untuk ${provider} belum diisi di Settings.`;
    }

    return NextResponse.json({ provider, data, message });
  } catch (err) {
    console.error('Quota fetch failed:', err);
    return NextResponse.json({ error: 'Failed to fetch quota' }, { status: 500 });
  }
}
