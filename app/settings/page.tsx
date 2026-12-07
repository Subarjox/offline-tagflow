'use client';

import { useState, useEffect } from 'react';
import { toast } from '@/components/ui/Toast';

interface AgyModelItem {
  id: string;
  name: string;
}

interface AgyStatusResponse {
  installed: boolean;
  version: string | null;
  authenticated: boolean;
  selectedModel: string;
  models: AgyModelItem[];
  binaryPath: string | null;
  error?: string;
}

type Tuning = Record<string, Record<string, unknown>>;

type AiProviderId = 'agy_headless' | 'deepseek' | 'gemini' | 'openai' | 'anthropic';

interface SettingsResponse {
  ai_provider: string;
  gemini_model: string;
  deepseek_model?: string;
  openai_model?: string;
  openai_base_url?: string;
  anthropic_model?: string;
  has_gemini_key?: boolean;
  has_deepseek_key?: boolean;
  has_openai_key?: boolean;
  has_anthropic_key?: boolean;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  tuning?: Tuning;
  tuning_overrides?: Tuning;
}

interface ProviderMeta {
  id: AiProviderId;
  title: string;
  badge: string;
  subtitle: string;
  keyLabel: string;
  keyPlaceholder: string;
  modelLabel: string;
  presetModels: string[];
  defaultModel: string;
  warning?: string;
}

const PROVIDER_CARDS: readonly ProviderMeta[] = [
  {
    id: 'agy_headless',
    title: 'Antigravity CLI (OAuth)',
    badge: 'Gratis / OAuth',
    subtitle: 'Via Google OAuth CLI lokal tanpa API key',
    keyLabel: '',
    keyPlaceholder: '',
    modelLabel: 'Model Antigravity',
    presetModels: [],
    defaultModel: '',
  },
  {
    id: 'deepseek',
    title: 'DeepSeek API Key',
    badge: 'API Key',
    subtitle: 'Endpoint api.deepseek.com (wajib model Vision)',
    keyLabel: 'DeepSeek API Key',
    keyPlaceholder: 'sk-...',
    modelLabel: 'Model DeepSeek (Vision)',
    presetModels: ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'],
    defaultModel: 'deepseek-flash',
    warning:
      'PENTING: deepseek-chat & deepseek-reasoner hanya menerima teks (akan ditolak HTTP 400 saat mengirim gambar P&ID/Legend). Gunakan model multimodal/vision seperti deepseek-flash dan cek via tombol Tes Koneksi & Vision.',
  },
  {
    id: 'gemini',
    title: 'Gemini API Key',
    badge: 'API Key',
    subtitle: 'Google AI Studio REST Vision API langsung',
    keyLabel: 'Gemini API Key',
    keyPlaceholder: 'AIza...',
    modelLabel: 'Model Gemini (Vision)',
    presetModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    defaultModel: 'gemini-2.5-flash',
  },
  {
    id: 'openai',
    title: 'OpenAI-Compatible',
    badge: 'API Key / Custom',
    subtitle: 'OpenAI, OpenRouter, LiteLLM, Ollama/vLLM lokal',
    keyLabel: 'API Key OpenAI-Compatible',
    keyPlaceholder: 'sk-... atau key OpenRouter / local',
    modelLabel: 'Nama Model Vision',
    presetModels: ['gpt-4o', 'gpt-4.1', 'gpt-4o-mini'],
    defaultModel: 'gpt-4o',
  },
  {
    id: 'anthropic',
    title: 'Anthropic Claude',
    badge: 'API Key',
    subtitle: 'Claude Messages API dengan input gambar',
    keyLabel: 'Anthropic API Key',
    keyPlaceholder: 'sk-ant-...',
    modelLabel: 'Model Claude (Vision)',
    presetModels: [
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-haiku-20241022',
    ],
    defaultModel: 'claude-sonnet-4-20250514',
  },
];

const cardStyle: React.CSSProperties = {
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-card, 20px)',
  boxShadow: 'var(--shadow-card)',
  padding: '24px',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '12px',
  fontWeight: '600',
  color: 'var(--foreground-muted)',
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  marginBottom: '8px',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  height: '42px',
  padding: '0 12px',
  borderRadius: 'var(--radius-input, 10px)',
  border: '1px solid var(--border)',
  background: 'var(--surface-2)',
  color: 'var(--foreground)',
  fontSize: '14px',
  fontFamily: 'inherit',
  outline: 'none',
};

const selectStyle: React.CSSProperties = {
  ...inputStyle,
  cursor: 'pointer',
};

const buttonStyle: React.CSSProperties = {
  height: '38px',
  padding: '0 16px',
  borderRadius: 'var(--radius-button, 10px)',
  border: '1px solid var(--border)',
  background: 'var(--surface-2)',
  color: 'var(--foreground)',
  fontSize: '13px',
  fontWeight: '600',
  cursor: 'pointer',
  transition: 'all 150ms ease-out',
};

const primaryButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  background: 'var(--primary)',
  color: '#FFFFFF',
  border: '1px solid var(--primary)',
};

const hintStyle: React.CSSProperties = {
  fontSize: '11px',
  color: 'var(--foreground-muted)',
  marginTop: '4px',
  lineHeight: 1.4,
};

const sectionTitleStyle: React.CSSProperties = {
  fontSize: '13px',
  fontWeight: '600',
  color: 'var(--foreground)',
  marginBottom: '12px',
  paddingBottom: '8px',
  borderBottom: '1px solid var(--border)',
};

function NumberField({
  label, hint, value, step, min, max, onChange,
}: {
  label: string;
  hint?: string;
  value: unknown;
  step?: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
}) {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return (
    <div>
      <label style={labelStyle}>{label}</label>
      <input
        type="number"
        style={inputStyle}
        value={numeric}
        step={step ?? 1}
        min={min}
        max={max}
        onChange={e => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(n);
        }}
      />
      {hint && <p style={hintStyle}>{hint}</p>}
    </div>
  );
}

function BoolField({
  label, hint, value, onChange,
}: {
  label: string;
  hint?: string;
  value: unknown;
  onChange: (v: boolean) => void;
}) {
  const b = value === true;
  return (
    <div>
      <label style={labelStyle}>{label}</label>
      <select
        style={selectStyle}
        value={b ? 'true' : 'false'}
        onChange={e => onChange(e.target.value === 'true')}
      >
        <option value="false">Disabled</option>
        <option value="true">Enabled</option>
      </select>
      {hint && <p style={hintStyle}>{hint}</p>}
    </div>
  );
}

export default function SettingsPage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [aiProvider, setAiProvider] = useState<AiProviderId>('agy_headless');
  const [agyStatus, setAgyStatus] = useState<AgyStatusResponse | null>(null);
  const [checkingAgy, setCheckingAgy] = useState(false);

  const [selectedModel, setSelectedModel] = useState('');
  const [staleModelNotice, setStaleModelNotice] = useState('');

  // API Key provider state (isolated per provider; empty string keeps existing stored key untouched)
  const [apiKeys, setApiKeys] = useState<Record<'deepseek' | 'gemini' | 'openai' | 'anthropic', string>>({
    deepseek: '',
    gemini: '',
    openai: '',
    anthropic: '',
  });
  const [clearKeyFlags, setClearKeyFlags] = useState<Record<'deepseek' | 'gemini' | 'openai' | 'anthropic', boolean>>({
    deepseek: false,
    gemini: false,
    openai: false,
    anthropic: false,
  });
  const [hasSavedKey, setHasSavedKey] = useState<Record<'deepseek' | 'gemini' | 'openai' | 'anthropic', boolean>>({
    deepseek: false,
    gemini: false,
    openai: false,
    anthropic: false,
  });
  const [apiModels, setApiModels] = useState<Record<'deepseek' | 'gemini' | 'openai' | 'anthropic', string>>({
    deepseek: 'deepseek-flash',
    gemini: 'gemini-2.5-flash',
    openai: 'gpt-4o',
    anthropic: 'claude-sonnet-4-20250514',
  });
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState('');
  const [showKeyText, setShowKeyText] = useState(false);
  const [testingVision, setTestingVision] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    availableModels?: string[];
  } | null>(null);
  const [deepseekBalance, setDeepseekBalance] = useState<string | null>(null);

  const [tuning, setTuning] = useState<Tuning | null>(null);

  const pickPreferredModel = (models: AgyModelItem[], fallbackId?: string): string => {
    if (fallbackId && models.some(m => m.id === fallbackId)) return fallbackId;
    const mediumOrFlash = models.find(m => /medium|flash/i.test(m.id));
    return (mediumOrFlash ?? models[0])?.id || '';
  };

  const checkAgy = async (): Promise<AgyStatusResponse | null> => {
    setCheckingAgy(true);
    try {
      const res = await fetch('/api/settings/agy-status');
      const data = await res.json() as AgyStatusResponse;
      setAgyStatus(data);
      if (data.models.length > 0) {
        setSelectedModel(prev => {
          if (prev && data.models.some(m => m.id === prev)) {
            setStaleModelNotice('');
            return prev;
          }
          return pickPreferredModel(data.models, data.selectedModel);
        });
      }
      return data;
    } catch (e) {
      console.error('Failed to check AGY status', e);
      return null;
    } finally {
      setCheckingAgy(false);
    }
  };

  useEffect(() => {
    const load = async () => {
      try {
        const statusData = await checkAgy();
        try {
          const res = await fetch('/api/settings');
          if (res.ok) {
            const data = await res.json() as SettingsResponse;
            const loadedProvider = (
              ['agy_headless', 'deepseek', 'gemini', 'openai', 'anthropic'].includes(data.ai_provider)
                ? data.ai_provider
                : 'agy_headless'
            ) as AiProviderId;
            setAiProvider(loadedProvider);
            setHasSavedKey({
              deepseek: Boolean(data.has_deepseek_key),
              gemini: Boolean(data.has_gemini_key),
              openai: Boolean(data.has_openai_key),
              anthropic: Boolean(data.has_anthropic_key),
            });
            setApiModels({
              deepseek: data.deepseek_model || 'deepseek-flash',
              gemini: loadedProvider === 'gemini' && data.gemini_model ? data.gemini_model : 'gemini-2.5-flash',
              openai: data.openai_model || 'gpt-4o',
              anthropic: data.anthropic_model || 'claude-sonnet-4-20250514',
            });
            setOpenaiBaseUrl(data.openai_base_url || '');

            const availableModels = statusData?.models ?? [];
            if (availableModels.length > 0) {
              if (data.gemini_model && availableModels.some(m => m.id === data.gemini_model)) {
                setSelectedModel(data.gemini_model);
                setStaleModelNotice('');
              } else {
                const picked = pickPreferredModel(availableModels, statusData?.selectedModel);
                setSelectedModel(picked);
                if (data.gemini_model && loadedProvider === 'agy_headless') {
                  setStaleModelNotice(
                    `Model tersimpan "${data.gemini_model}" tidak tersedia di akun OAuth ini; diarahkan ke "${picked}". Klik Simpan untuk mengunci pilihan.`,
                  );
                }
              }
            } else if (data.gemini_model) {
              setSelectedModel(data.gemini_model);
            }
            if (data.tuning) {
              setTuning(data.tuning);
            }

            if (loadedProvider === 'deepseek' && data.has_deepseek_key) {
              void refreshDeepSeekBalance();
            }
          }
        } catch {
          // If local db settings endpoint not yet migrated
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Load failed');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const refreshDeepSeekBalance = async () => {
    try {
      const r = await fetch('/api/quota?force=true');
      if (!r.ok) return;
      const q = await r.json();
      if (q?.data?.balance !== undefined) {
        const cur = String(q.data.currency || 'USD').toUpperCase();
        setDeepseekBalance(`${cur === 'USD' ? '$' : ''}${q.data.balance} ${cur}`);
      }
    } catch {}
  };

  const setTuningValue = (path: string[], value: unknown) => {
    setTuning(prev => {
      if (!prev) return prev;
      const next: Tuning = { ...prev };
      const [head, ...rest] = path;
      const group = { ...(next[head] ?? {}) } as Record<string, unknown>;
      let cursor = group;
      for (let i = 0; i < rest.length - 1; i++) {
        cursor[rest[i]] = { ...(cursor[rest[i]] as Record<string, unknown> ?? {}) };
        cursor = cursor[rest[i]] as Record<string, unknown>;
      }
      const leaf = rest[rest.length - 1];
      cursor[leaf] = value;
      next[head] = group;
      return next;
    });
  };

  const handleTestVision = async () => {
    if (aiProvider === 'agy_headless') return;
    setTestingVision(true);
    setTestResult(null);
    try {
      const apiKeyInput = apiKeys[aiProvider].trim();
      const res = await fetch('/api/settings/test-provider', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider,
          apiKey: apiKeyInput || undefined,
          model: apiModels[aiProvider],
          baseUrl: aiProvider === 'openai' ? openaiBaseUrl : undefined,
        }),
      });
      const data = await res.json() as {
        ok: boolean;
        model?: string;
        latencyMs?: number;
        error?: string;
        availableModels?: string[];
      };
      if (data.ok) {
        const msg = `Koneksi & Vision OK (${data.model}, ${data.latencyMs ?? 0}ms)`;
        setTestResult({ ok: true, message: msg, availableModels: data.availableModels });
        toast.success(msg);
        if (aiProvider === 'deepseek') {
          void refreshDeepSeekBalance();
        }
      } else {
        const msg = data.error || 'Tes koneksi & vision gagal.';
        setTestResult({ ok: false, message: msg, availableModels: data.availableModels });
        toast.error(msg, 7000);
      }
    } catch {
      const msg = 'Gagal menghubungi server untuk tes koneksi.';
      setTestResult({ ok: false, message: msg });
      toast.error(msg);
    } finally {
      setTestingVision(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');

    try {
      const bodyPayload: Record<string, unknown> = {
        ai_provider: aiProvider,
        tuning: tuning ?? undefined,
      };

      if (aiProvider === 'agy_headless') {
        bodyPayload.gemini_model = selectedModel;
      } else {
        if (aiProvider === 'gemini') bodyPayload.gemini_model = apiModels.gemini;
        if (aiProvider === 'deepseek') bodyPayload.deepseek_model = apiModels.deepseek;
        if (aiProvider === 'openai') {
          bodyPayload.openai_model = apiModels.openai;
          bodyPayload.openai_base_url = openaiBaseUrl;
        }
        if (aiProvider === 'anthropic') bodyPayload.anthropic_model = apiModels.anthropic;
      }

      const keyFieldMap: Record<'deepseek' | 'gemini' | 'openai' | 'anthropic', string> = {
        deepseek: 'deepseek_api_key',
        gemini: 'gemini_api_key',
        openai: 'openai_api_key',
        anthropic: 'anthropic_api_key',
      };
      for (const p of ['deepseek', 'gemini', 'openai', 'anthropic'] as const) {
        if (clearKeyFlags[p]) {
          bodyPayload[keyFieldMap[p]] = null;
        } else if (apiKeys[p].trim()) {
          bodyPayload[keyFieldMap[p]] = apiKeys[p].trim();
        }
      }

      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });

      const payload = await res.json().catch(() => ({})) as SettingsResponse & { error?: string };
      if (!res.ok) {
        throw new Error(payload.error || 'Gagal menyimpan pengaturan');
      }

      setHasSavedKey({
        deepseek: Boolean(payload.has_deepseek_key),
        gemini: Boolean(payload.has_gemini_key),
        openai: Boolean(payload.has_openai_key),
        anthropic: Boolean(payload.has_anthropic_key),
      });
      setApiKeys({ deepseek: '', gemini: '', openai: '', anthropic: '' });
      setClearKeyFlags({ deepseek: false, gemini: false, openai: false, anthropic: false });
      if (aiProvider === 'deepseek' && payload.has_deepseek_key) {
        void refreshDeepSeekBalance();
      }

      const activeLabel =
        aiProvider === 'agy_headless'
          ? `Antigravity OAuth ("${selectedModel || 'CLI Default'}")`
          : `${PROVIDER_CARDS.find(c => c.id === aiProvider)?.title} ("${apiModels[aiProvider]}")`;
      const msg = `Pengaturan berhasil disimpan. Engine aktif: ${activeLabel}.`;
      setStaleModelNotice('');
      setSuccess(msg);
      toast.success(msg);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Gagal menyimpan';
      setError(errMsg);
      toast.error(errMsg);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div style={{ maxWidth: '800px', margin: '0 auto', padding: '40px 20px', textAlign: 'center' }}>
        <p style={{ color: 'var(--foreground-muted)' }}>Memuat pengaturan Offline-Tagflow...</p>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '880px', margin: '0 auto', padding: '40px 20px' }}>
      <div style={{ marginBottom: '32px' }}>
        <h1 style={{ fontSize: '28px', fontWeight: 'bold', color: 'var(--foreground)', marginBottom: '8px' }}>
          Settings
        </h1>
        <p style={{ color: 'var(--foreground-muted)', fontSize: '14px' }}>
          Konfigurasi mesin penalaran Antigravity CLI (OAuth) dan parameter tuning deteksi offline.
        </p>
      </div>

      {error && (
        <div style={{
          padding: '12px 16px',
          borderRadius: '12px',
          border: '1px solid #ef4444',
          background: 'rgba(239, 68, 68, 0.1)',
          color: '#ef4444',
          fontSize: '13px',
          marginBottom: '20px',
        }}>
          {error}
        </div>
      )}

      {success && (
        <div style={{
          padding: '12px 16px',
          borderRadius: '12px',
          border: '1px solid #10b981',
          background: 'rgba(16, 185, 129, 0.1)',
          color: '#10b981',
          fontSize: '13px',
          marginBottom: '20px',
        }}>
          {success}
        </div>
      )}

      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        {/* Engine Selector */}
        <div style={cardStyle}>
          <div style={{ marginBottom: '14px' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 'bold', color: 'var(--foreground)' }}>
              Pilih Engine AI Aktif
            </h2>
            <p style={{ fontSize: '13px', color: 'var(--foreground-muted)', marginTop: '4px' }}>
              Pilih apakah deteksi P&amp;ID &amp; Legend memakai Antigravity CLI (OAuth) atau API Key HTTP langsung. Mengubah ke API Key tidak mengubah konfigurasi AGY.
            </p>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: '10px' }}>
            {PROVIDER_CARDS.map((card) => {
              const selected = aiProvider === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => {
                    setAiProvider(card.id);
                    setTestResult(null);
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '12px',
                    borderRadius: '12px',
                    border: selected ? '2px solid var(--primary)' : '1px solid var(--border)',
                    background: selected ? 'rgba(59, 130, 246, 0.08)' : 'var(--surface-2)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                    <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--foreground)' }}>
                      {card.title}
                    </span>
                    <span
                      style={{
                        fontSize: '10px',
                        fontWeight: 600,
                        padding: '2px 6px',
                        borderRadius: '999px',
                        background: selected ? 'var(--primary)' : 'var(--surface)',
                        color: selected ? '#fff' : 'var(--foreground-muted)',
                      }}
                    >
                      {card.badge}
                    </span>
                  </div>
                  <span style={{ fontSize: '11px', color: 'var(--foreground-muted)', lineHeight: 1.35 }}>
                    {card.subtitle}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Antigravity CLI OAuth Card (Shown when agy_headless is active) */}
        {aiProvider === 'agy_headless' ? (
        <div style={cardStyle}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '20px' }}>
            <div>
              <h2 style={{ fontSize: '18px', fontWeight: 'bold', color: 'var(--foreground)' }}>
                Antigravity Headless (OAuth Engine)
              </h2>
              <p style={{ fontSize: '13px', color: 'var(--foreground-muted)', marginTop: '4px' }}>
                Otentikasi model langsung melalui sesi Akun Google via Antigravity CLI tanpa perlu input API Key.
              </p>
            </div>
            <div>
              {agyStatus?.authenticated ? (
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: 'rgba(16, 185, 129, 0.15)',
                  color: '#10b981',
                  border: '1px solid #10b981',
                  borderRadius: '20px',
                  padding: '4px 12px',
                  fontSize: '12px',
                  fontWeight: '600',
                }}>
                  ● OAuth Terotentikasi
                </span>
              ) : (
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: 'rgba(245, 158, 11, 0.15)',
                  color: '#f59e0b',
                  border: '1px solid #f59e0b',
                  borderRadius: '20px',
                  padding: '4px 12px',
                  fontSize: '12px',
                  fontWeight: '600',
                }}>
                  ▲ Belum Terotentikasi
                </span>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
            <div>
              <label style={labelStyle}>Status Instalasi CLI</label>
              <div style={{
                ...inputStyle,
                display: 'flex',
                alignItems: 'center',
                color: agyStatus?.installed ? 'var(--foreground)' : '#ef4444',
              }}>
                {agyStatus?.installed
                  ? `Terinstal (v${agyStatus.version || '1.0'})`
                  : 'Tidak ditemukan (Jalankan start.bat)'}
              </div>
            </div>

            <div>
              <label style={labelStyle}>Pilih Model Antigravity (OAuth)</label>
              <select
                style={selectStyle}
                value={selectedModel}
                onChange={e => {
                  setSelectedModel(e.target.value);
                  setStaleModelNotice('');
                }}
                disabled={!agyStatus?.authenticated || (agyStatus?.models.length ?? 0) === 0}
              >
                {agyStatus?.models && agyStatus.models.length > 0 ? (
                  agyStatus.models.map(m => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id})
                    </option>
                  ))
                ) : (
                  <option value={selectedModel || ''}>
                    {selectedModel ? `${selectedModel} (Menunggu status AGY)` : 'Login agy CLI untuk memuat daftar model'}
                  </option>
                )}
              </select>
              <p style={hintStyle}>
                {staleModelNotice || 'Daftar model disinkronkan otomatis dari sesi Google OAuth CLI.'}
              </p>
            </div>
          </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '16px' }}>
              <button
                type="button"
                onClick={async () => {
                  const res = await checkAgy();
                  if (res?.authenticated) {
                    toast.success(`Status AGY aktif (${res.models.length} model tersedia)`);
                  } else {
                    toast.error('Sesi OAuth AGY belum aktif atau CLI belum terpasang');
                  }
                }}
                disabled={checkingAgy}
                style={{
                  ...buttonStyle,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                }}
              >
                {checkingAgy ? 'Memeriksa Sesi...' : '↻ Segarkan Status OAuth & Model'}
              </button>
            </div>

          {!agyStatus?.authenticated && (
            <div style={{
              padding: '12px 16px',
              borderRadius: '8px',
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              fontSize: '12px',
              color: 'var(--foreground-muted)',
              lineHeight: 1.5,
            }}>
              💡 <strong>Cara Login OAuth:</strong> Buka Command Prompt / PowerShell, ketik perintah <code>agy</code>, lalu selesaikan login Akun Google di browser yang terbuka otomatis. Setelah itu klik tombol <em>Segarkan Status</em> di atas.
            </div>
          )}
        </div>
        ) : (
        (() => {
          const activeCard = PROVIDER_CARDS.find((c) => c.id === aiProvider)!;
          const pKey = aiProvider as 'deepseek' | 'gemini' | 'openai' | 'anthropic';
          const keySaved = hasSavedKey[pKey] && !clearKeyFlags[pKey];
          const modelSuggestions = Array.from(
            new Set([
              ...activeCard.presetModels,
              ...(testResult?.availableModels || []),
              apiModels[pKey],
            ].filter(Boolean)),
          );
          const isTextOnlyDeepSeek =
            aiProvider === 'deepseek' &&
            /^(deepseek-chat|deepseek-reasoner)$/i.test(apiModels.deepseek.trim());

          return (
            <div style={cardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '18px', gap: '12px', flexWrap: 'wrap' }}>
                <div>
                  <h2 style={{ fontSize: '18px', fontWeight: 'bold', color: 'var(--foreground)' }}>
                    {activeCard.title}
                  </h2>
                  <p style={{ fontSize: '13px', color: 'var(--foreground-muted)', marginTop: '4px' }}>
                    {activeCard.subtitle}
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {aiProvider === 'deepseek' && deepseekBalance && (
                    <span style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      padding: '4px 10px',
                      borderRadius: '20px',
                      background: 'var(--surface-2)',
                      border: '1px solid var(--border)',
                      color: 'var(--foreground)',
                    }}>
                      Saldo: {deepseekBalance}
                    </span>
                  )}
                  <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: keySaved ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                    color: keySaved ? '#10b981' : '#f59e0b',
                    border: `1px solid ${keySaved ? '#10b981' : '#f59e0b'}`,
                    borderRadius: '20px',
                    padding: '4px 12px',
                    fontSize: '12px',
                    fontWeight: 600,
                  }}>
                    {keySaved ? '● API Key Tersimpan' : clearKeyFlags[pKey] ? '○ Akan Dihapus Saat Simpan' : '▲ Belum Ada API Key'}
                  </span>
                </div>
              </div>

              {activeCard.warning && (
                <div style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  background: isTextOnlyDeepSeek ? 'rgba(239, 68, 68, 0.1)' : 'rgba(245, 158, 11, 0.1)',
                  border: `1px solid ${isTextOnlyDeepSeek ? '#ef4444' : '#f59e0b'}`,
                  color: isTextOnlyDeepSeek ? '#ef4444' : 'var(--foreground)',
                  fontSize: '12px',
                  lineHeight: 1.5,
                  marginBottom: '16px',
                }}>
                  {activeCard.warning}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
                <div>
                  <label style={labelStyle}>{activeCard.keyLabel}</label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type={showKeyText ? 'text' : 'password'}
                      style={inputStyle}
                      value={apiKeys[pKey]}
                      onChange={(e) => {
                        const val = e.target.value;
                        setApiKeys((prev) => ({ ...prev, [pKey]: val }));
                        setClearKeyFlags((prev) => ({ ...prev, [pKey]: false }));
                      }}
                      placeholder={
                        keySaved
                          ? '•••••••• (kosongkan jika tetap pakai key tersimpan)'
                          : activeCard.keyPlaceholder
                      }
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKeyText((v) => !v)}
                      style={{ ...buttonStyle, height: '42px', padding: '0 12px', flexShrink: 0 }}
                    >
                      {showKeyText ? 'Tutup' : 'Lihat'}
                    </button>
                    {keySaved && (
                      <button
                        type="button"
                        onClick={() => {
                          setApiKeys((prev) => ({ ...prev, [pKey]: '' }));
                          setClearKeyFlags((prev) => ({ ...prev, [pKey]: true }));
                        }}
                        style={{ ...buttonStyle, height: '42px', padding: '0 10px', flexShrink: 0, color: '#ef4444' }}
                        title="Hapus API Key tersimpan saat klik Simpan"
                      >
                        Hapus
                      </button>
                    )}
                  </div>
                  <p style={hintStyle}>
                    Disimpan terpusat di PostgreSQL server lokal, terpisah dari sesi OAuth Antigravity.
                  </p>
                </div>

                <div>
                  <label style={labelStyle}>{activeCard.modelLabel}</label>
                  <input
                    type="text"
                    list={`models-list-${pKey}`}
                    style={inputStyle}
                    value={apiModels[pKey]}
                    onChange={(e) => {
                      const val = e.target.value;
                      setApiModels((prev) => ({ ...prev, [pKey]: val }));
                    }}
                    placeholder={activeCard.defaultModel}
                  />
                  <datalist id={`models-list-${pKey}`}>
                    {modelSuggestions.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
                    {activeCard.presetModels.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setApiModels((prev) => ({ ...prev, [pKey]: preset }))}
                        style={{
                          fontSize: '11px',
                          padding: '2px 8px',
                          borderRadius: '999px',
                          border: apiModels[pKey] === preset ? '1px solid var(--primary)' : '1px solid var(--border)',
                          background: apiModels[pKey] === preset ? 'rgba(59, 130, 246, 0.12)' : 'var(--surface-2)',
                          color: 'var(--foreground)',
                          cursor: 'pointer',
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {aiProvider === 'openai' && (
                <div style={{ marginBottom: '16px' }}>
                  <label style={labelStyle}>Custom Base URL (Opsional)</label>
                  <input
                    type="url"
                    style={inputStyle}
                    value={openaiBaseUrl}
                    onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1 (kosongkan untuk default OpenAI)"
                  />
                  <p style={hintStyle}>
                    Contoh: <code>https://openrouter.ai/api/v1</code>, LiteLLM, atau server lokal seperti <code>http://localhost:11434/v1</code> (Ollama Vision).
                  </p>
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                <div style={{ fontSize: '12px', color: testResult ? (testResult.ok ? '#10b981' : '#ef4444') : 'var(--foreground-muted)' }}>
                  {testResult
                    ? `${testResult.ok ? '✓' : '✕'} ${testResult.message}`
                    : 'Klik Tes Koneksi & Vision untuk memastikan key valid dan model mendukung input gambar sebelum scan P&ID.'}
                </div>
                <button
                  type="button"
                  onClick={handleTestVision}
                  disabled={testingVision}
                  style={buttonStyle}
                >
                  {testingVision ? 'Menguji Vision API...' : '⚡ Tes Koneksi & Vision'}
                </button>
              </div>
            </div>
          );
        })()
        )}

        {/* Tuning & Quality Parameters */}
        <div style={cardStyle}>
          <div style={sectionTitleStyle}>Spatial Association & Verification Tuning</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
            <NumberField
              label="Tag Max Search Radius (px)"
              hint="Jarak maksimal asosiasi Euclidean antara tag instrumen dan simbol."
              value={tuning?.spatial?.tagMaxSearchRadius ?? 250}
              step={10}
              min={50}
              max={1000}
              onChange={v => setTuningValue(['spatial', 'tagMaxSearchRadius'], v)}
            />
            <NumberField
              label="Symbol NMS IoU Threshold"
              hint="Batas ambang tumpang tindih untuk deduplikasi simbol identik."
              value={tuning?.performance?.nmsIouThreshold ?? 0.45}
              step={0.05}
              min={0.1}
              max={0.9}
              onChange={v => setTuningValue(['performance', 'nmsIouThreshold'], v)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
            <BoolField
              label="Strict ISA-5.1 Prefix Gate"
              hint="Wajibkan prefix tag sesuai standar penamaan instrumen (e.g. PT, TE, FCV)."
              value={tuning?.validation?.strictIsa51Gate ?? true}
              onChange={v => setTuningValue(['validation', 'strictIsa51Gate'], v)}
            />
            <NumberField
              label="Render PDF DPI"
              hint="Resolusi render halaman PDF untuk pembacaan teks tajam."
              value={tuning?.rendering?.pdfDpi ?? 300}
              step={50}
              min={150}
              max={600}
              onChange={v => setTuningValue(['rendering', 'pdfDpi'], v)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginTop: '16px' }}>
            <NumberField
              label="Paralel Region Deteksi (Concurrency)"
              hint="Jumlah potongan P&ID yang diproses bersamaan (1-6). Default 3 untuk mempercepat ~3x tanpa membebani akun."
              value={tuning?.regions?.concurrency ?? 3}
              step={1}
              min={1}
              max={6}
              onChange={v => setTuningValue(['regions', 'concurrency'], v)}
            />
            <div>
              <label style={labelStyle}>Grid Potongan Region P&amp;ID</label>
              <select
                style={selectStyle}
                value={`${Number(tuning?.regions?.cols ?? 0)}x${Number(tuning?.regions?.rows ?? 0)}`}
                onChange={e => {
                  const [c, r] = e.target.value.split('x').map(Number);
                  setTuning(prev => {
                    if (!prev) return prev;
                    return {
                      ...prev,
                      regions: {
                        ...(prev.regions ?? {}),
                        cols: Number.isFinite(c) ? c : 0,
                        rows: Number.isFinite(r) ? r : 0,
                      },
                    };
                  });
                }}
              >
                <option value="0x0">Auto (Default 4×2 = 8 Region Landscape)</option>
                <option value="3x2">3×2 (6 Region — Tercepat)</option>
                <option value="4x2">4×2 (8 Region — Seimbang)</option>
                <option value="5x2">5×2 (10 Region — Rapat Horizontal)</option>
                <option value="4x3">4×3 (12 Region — Paling Detail)</option>
              </select>
              <p style={hintStyle}>Ubah jumlah potongan per lembar untuk menguji keseimbangan kecepatan vs detail.</p>
            </div>
          </div>
        </div>

        {/* Action Button */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
          <button
            type="submit"
            disabled={saving}
            style={primaryButtonStyle}
          >
            {saving ? 'Menyimpan...' : 'Simpan Pengaturan'}
          </button>
        </div>
      </form>
    </div>
  );
}
