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

interface SettingsResponse {
  ai_provider: string;
  gemini_model: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  tuning?: Tuning;
  tuning_overrides?: Tuning;
}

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

  const [agyStatus, setAgyStatus] = useState<AgyStatusResponse | null>(null);
  const [checkingAgy, setCheckingAgy] = useState(false);

  const [selectedModel, setSelectedModel] = useState('');
  const [staleModelNotice, setStaleModelNotice] = useState('');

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
            const availableModels = statusData?.models ?? [];
            if (availableModels.length > 0) {
              if (data.gemini_model && availableModels.some(m => m.id === data.gemini_model)) {
                setSelectedModel(data.gemini_model);
                setStaleModelNotice('');
              } else {
                const picked = pickPreferredModel(availableModels, statusData?.selectedModel);
                setSelectedModel(picked);
                if (data.gemini_model) {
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

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');

    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ai_provider: 'agy_headless',
          gemini_model: selectedModel,
          tuning: tuning ?? undefined,
        }),
      });

      const payload = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) {
        throw new Error(payload.error || 'Gagal menyimpan pengaturan');
      }

      const msg = `Pengaturan berhasil disimpan. Model "${selectedModel || 'CLI Default'}" aktif.`;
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
        {/* Antigravity CLI OAuth Card */}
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
