'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useUser } from '@/components/UserContext';
import {
  LayoutDashboard,
  FolderKanban,
  ScanSearch,
  GitFork,
  BookOpen,
  BookOpenCheck,
  Settings,
  Sparkles,
  ExternalLink,
  LogOut,
  User as UserIcon,
  Users,
  X,
  RefreshCw,
  Download,
} from 'lucide-react';
import { toast } from '@/components/ui/Toast';

interface SystemVersionStatus {
  localVersion: string;
  localCommitShort: string | null;
  remoteVersion: string | null;
  remoteCommitShort: string | null;
  remoteCommitMessage: string | null;
  isGitRepo: boolean;
  hasLocalChanges: boolean;
  updateAvailable: boolean;
  localAhead: boolean;
  checkError: string | null;
}

const MAIN_ITEMS = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/projects', label: 'Projects', icon: FolderKanban },
];

const TOOL_ITEMS = [
  { href: '/detection', label: 'Detection', icon: ScanSearch },
  { href: '/mdo', label: 'MDO Flow', icon: GitFork },
  { href: '/legends', label: 'Legends', icon: BookOpen },
];

const SETTINGS_ITEMS = [
  { href: '/guide', label: 'User Guide', icon: BookOpenCheck },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export default function SidebarNav({ onClose }: { onClose?: () => void } = {}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, refreshUser } = useUser();
  const [versionInfo, setVersionInfo] = React.useState<SystemVersionStatus | null>(null);
  const [checkingVersion, setCheckingVersion] = React.useState(false);
  const [updating, setUpdating] = React.useState(false);
  const [updateMessage, setUpdateMessage] = React.useState(
    'Mematikan server sementara, menarik pembaruan dari GitHub, dan menyalakan ulang aplikasi...'
  );

  const fetchVersionStatus = React.useCallback(async (force = false) => {
    setCheckingVersion(true);
    try {
      const res = await fetch(`/api/system/version${force ? '?force=true' : ''}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data: SystemVersionStatus = await res.json();
      setVersionInfo(data);
      if (force) {
        if (data.checkError) {
          toast.error(`Gagal cek update: ${data.checkError}`);
        } else if (data.updateAvailable) {
          toast.info(`Update tersedia: v${data.remoteVersion || data.remoteCommitShort}`);
        } else {
          toast.success('Aplikasi sudah versi terbaru.');
        }
      }
    } catch {
      if (force) {
        toast.error('Gagal memeriksa pembaruan ke GitHub.');
      }
    } finally {
      setCheckingVersion(false);
    }
  }, []);

  React.useEffect(() => {
    if (!loading && user) {
      void fetchVersionStatus(false);
    }
  }, [loading, user, fetchVersionStatus]);

  const handleStartUpdate = async () => {
    if (!versionInfo || updating) return;
    const targetLabel = versionInfo.remoteVersion
      ? `v${versionInfo.remoteVersion} (${versionInfo.remoteCommitShort ?? 'latest'})`
      : versionInfo.remoteCommitShort ?? 'terbaru';
    const warningText = versionInfo.hasLocalChanges
      ? '\n\nPERHATIAN: Terdeteksi perubahan lokal yang belum di-commit. Pastikan tidak ada perubahan penting yang bentrok.'
      : '';
    const confirmed = window.confirm(
      `Mulai auto-update ke ${targetLabel}?\n\nServer akan dimatikan sebentar, cache Next.js dibersihkan, lalu dinyalakan ulang otomatis.${warningText}`
    );
    if (!confirmed) return;

    setUpdating(true);
    setUpdateMessage('Mengirim perintah update ke server...');
    try {
      const res = await fetch('/api/system/update', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUpdating(false);
        toast.error(data.error || 'Gagal memulai auto-update.');
        return;
      }

      setUpdateMessage(
        data.message || 'Server sedang dimatikan dan diperbarui dari GitHub. Mohon tunggu...'
      );

      // Wait briefly for the server process to terminate before polling /api/health
      await new Promise((r) => setTimeout(r, 4000));

      let attempts = 0;
      const maxAttempts = 60; // ~120s
      while (attempts < maxAttempts) {
        attempts += 1;
        setUpdateMessage(`Menunggu server menyala kembali... (${attempts * 2} detik)`);
        try {
          const healthRes = await fetch('/api/health', { cache: 'no-store' });
          if (healthRes.ok) {
            setUpdateMessage('Server sudah aktif kembali! Memuat ulang halaman...');
            window.location.reload();
            return;
          }
        } catch {
          // Server is restarting; keep polling
        }
        await new Promise((r) => setTimeout(r, 2000));
      }

      setUpdating(false);
      toast.error('Server belum merespons setelah 2 menit. Coba muat ulang halaman secara manual.');
    } catch {
      setUpdating(false);
      toast.error('Koneksi gagal saat memulai update.');
    }
  };
  const [engineInfo, setEngineInfo] = React.useState<{ provider: string; model: string }>({
    provider: 'AI Engine',
    model: '',
  });

  React.useEffect(() => {
    fetch('/api/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.ai_provider) {
          const prov = String(data.ai_provider);
          const model =
            prov === 'openai'
              ? data.openai_model
              : prov === 'gemini' || prov === 'agy_headless'
              ? data.gemini_model
              : prov === 'anthropic'
              ? data.anthropic_model
              : data.deepseek_model;
          const providerLabel =
            prov === 'agy_headless'
              ? 'AGY OAuth'
              : prov === 'openai'
              ? 'OpenAI-Compat'
              : prov.charAt(0).toUpperCase() + prov.slice(1);
          setEngineInfo({
            provider: providerLabel,
            model: model || '',
          });
        }
      })
      .catch(() => {});
  }, [pathname]);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      await refreshUser();
      window.location.href = '/login';

    } catch {}
  };

  const isActive = (href: string) =>
    href === '/' ? pathname === '/' : pathname.startsWith(href);

  const navGroups = [
    { title: 'Main', items: MAIN_ITEMS },
    { title: 'Tools', items: TOOL_ITEMS },
    {
      title: 'Settings',
      items: [
        ...SETTINGS_ITEMS,
        ...(user?.role === 'SUPERADMIN' ? [{ href: '/users', label: 'User Management', icon: Users }] : []),
      ],
    },
  ];

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        justifyContent: 'space-between',
        padding: '24px 16px 20px',
        boxSizing: 'border-box',
        overflowY: 'auto',
      }}
    >
      <div>
        {/* Brand / Logo */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '4px 8px 24px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
            marginBottom: 20,
          }}
        >
          <Link
            href="/"
            onClick={onClose}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              textDecoration: 'none',
              minWidth: 0,
            }}
          >
            {/* TagFlow Logo */}
            <img
              src="/logo.svg"
              alt="TagFlow Logo"
              width={42}
              height={42}
              style={{
                width: 42,
                height: 42,
                borderRadius: 10,
                flexShrink: 0,
                boxShadow: '0 4px 12px rgba(0, 0, 0, 0.12)',
              }}
            />
            <div>
              <span
                style={{
                  fontSize: 22,
                  fontWeight: 700,
                  color: '#FFFFFF',
                  letterSpacing: '-0.02em',
                  lineHeight: 1.1,
                  display: 'block',
                }}
              >
                TagFlow.
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 500,
                  color: 'var(--sidebar-item-text, #DCE3FF)',
                  opacity: 0.85,
                  letterSpacing: '0.01em',
                  lineHeight: 1.25,
                  display: 'block',
                  marginTop: 2,
                }}
              >
                AI Asset Detection<br />Intelligence
              </span>
            </div>
          </Link>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup Menu"
              style={{
                background: 'rgba(255, 255, 255, 0.12)',
                border: 'none',
                color: '#FFFFFF',
                width: 32,
                height: 32,
                borderRadius: 8,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <X size={18} />
            </button>
          )}
        </div>

        {/* Grouped Navigation */}
        <nav style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {navGroups.map((group) => (
            <div key={group.title} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <p
                style={{
                  padding: '0 12px 6px',
                  fontSize: 10,
                  fontWeight: 700,
                  color: 'var(--sidebar-item-text, #DCE3FF)',
                  opacity: 0.65,
                  textTransform: 'uppercase',
                  letterSpacing: '0.08em',
                  margin: 0,
                }}
              >
                {group.title}
              </p>
              {group.items.map(({ href, label, icon: Icon }) => {
                const active = isActive(href);
                return (
                  <Link
                    key={href}
                    href={href}
                    onClick={onClose}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      height: 40,
                      padding: '0 14px',
                      borderRadius: 'var(--radius-button, 10px)',
                      textDecoration: 'none',
                      fontSize: 14,
                      fontWeight: 600,
                      transition: 'all 150ms ease-out',
                      color: active
                        ? 'var(--sidebar-item-active-text, #1E2347)'
                        : 'var(--sidebar-item-text, #DCE3FF)',
                      background: active
                        ? 'var(--sidebar-item-active-bg, #FFFFFF)'
                        : 'transparent',
                      boxShadow: active ? '0 4px 12px rgba(0, 0, 0, 0.1)' : 'none',
                    }}
                    onMouseEnter={(e) => {
                      if (!active) {
                        e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.1)';
                        e.currentTarget.style.color = '#FFFFFF';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (!active) {
                        e.currentTarget.style.backgroundColor = 'transparent';
                        e.currentTarget.style.color = 'var(--sidebar-item-text, #DCE3FF)';
                      }
                    }}
                  >
                    <Icon
                      size={19}
                      strokeWidth={2}
                      style={{
                        color: active ? 'var(--primary, #3451D1)' : 'currentColor',
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ whiteSpace: 'nowrap' }}>{label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
      </div>

      {/* Support / System Status Box */}
      <div
        style={{
          background: 'var(--sidebar-support-bg, #4A66DE)',
          borderRadius: 14,
          padding: 16,
          color: '#FFFFFF',
          marginTop: 20,
          boxShadow: '0 4px 16px rgba(0, 0, 0, 0.12)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: 'var(--success, #2FB584)',
              boxShadow: '0 0 8px rgba(47, 181, 132, 0.6)',
              display: 'inline-block',
            }}
          />
          <span style={{ fontSize: 12, fontWeight: 600, color: '#FFFFFF' }}>AI Detection Engine</span>
        </div>
        <p style={{ fontSize: 11, color: 'rgba(255, 255, 255, 0.85)', margin: '0 0 12px', lineHeight: 1.4 }}>
          {engineInfo.provider} {engineInfo.model ? `(${engineInfo.model})` : ''} & queue worker active for P&ID extraction.
        </p>
        <Link href="/settings" onClick={onClose} style={{ textDecoration: 'none', display: 'block' }}>
          <button
            type="button"
            style={{
              width: '100%',
              height: 32,
              borderRadius: 8,
              background: 'var(--accent, #6CC8F2)',
              color: '#FFFFFF',
              border: 'none',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              transition: 'background-color 150ms ease-out',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = '#52BDEC';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--accent, #6CC8F2)';
            }}
          >
            <span>Engine Settings</span>
            <ExternalLink size={12} />
          </button>
        </Link>
      </div>

      {/* App Version & Auto-Update Status */}
      {user && (
        <div
          style={{
            marginTop: 10,
            padding: '8px 10px',
            background: versionInfo?.updateAvailable
              ? 'rgba(59, 130, 246, 0.14)'
              : 'rgba(255, 255, 255, 0.05)',
            border: versionInfo?.updateAvailable
              ? '1px solid rgba(96, 165, 250, 0.45)'
              : '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: '#FFFFFF',
                  fontFamily: 'monospace',
                }}
              >
                v{versionInfo?.localVersion ?? '...'}
              </span>
              {versionInfo?.localCommitShort && (
                <span
                  style={{
                    fontSize: 10,
                    color: 'rgba(255, 255, 255, 0.5)',
                    fontFamily: 'monospace',
                  }}
                >
                  #{versionInfo.localCommitShort}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => fetchVersionStatus(true)}
              disabled={checkingVersion || updating}
              title={
                versionInfo?.checkError
                  ? `Error cek update: ${versionInfo.checkError}`
                  : 'Cek update dari GitHub'
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 7px',
                borderRadius: 6,
                border: '1px solid rgba(255, 255, 255, 0.14)',
                background: 'rgba(255, 255, 255, 0.06)',
                color: 'rgba(255, 255, 255, 0.85)',
                fontSize: 10,
                fontWeight: 600,
                cursor: checkingVersion || updating ? 'not-allowed' : 'pointer',
              }}
            >
              <RefreshCw
                size={11}
                style={checkingVersion ? { animation: 'spin 1s linear infinite' } : undefined}
              />
              <span>Cek</span>
            </button>
          </div>

          {versionInfo?.updateAvailable ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
              }}
            >
              <span
                title={versionInfo.remoteCommitMessage ?? undefined}
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: '#93C5FD',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                Update v{versionInfo.remoteVersion || versionInfo.remoteCommitShort}
              </span>
              {user.role === 'SUPERADMIN' ? (
                <button
                  type="button"
                  onClick={handleStartUpdate}
                  disabled={updating}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 8px',
                    borderRadius: 6,
                    border: 'none',
                    background: '#2563EB',
                    color: '#FFFFFF',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: updating ? 'not-allowed' : 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <Download size={11} />
                  <span>Update</span>
                </button>
              ) : (
                <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.6)' }}>
                  Hubungi Admin
                </span>
              )}
            </div>
          ) : (
            <div
              style={{
                fontSize: 10,
                color: versionInfo?.checkError
                  ? '#FCA5A5'
                  : versionInfo?.localAhead
                    ? '#FCD34D'
                    : 'rgba(255, 255, 255, 0.48)',
              }}
            >
              {checkingVersion
                ? 'Memeriksa GitHub...'
                : versionInfo?.checkError
                  ? 'Offline / gagal cek GitHub'
                  : versionInfo?.localAhead
                    ? 'Lokal lebih baru (belum di-push)'
                    : 'Sudah versi terbaru'}
            </div>
          )}
        </div>
      )}

      {/* User Account / Auth Section */}
      <div
        style={{
          marginTop: 12,
          padding: '10px 12px',
          background: 'rgba(255, 255, 255, 0.08)',
          borderRadius: 12,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        {user ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  background: 'var(--primary, #3451D1)',
                  color: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 13,
                  fontWeight: 700,
                  flexShrink: 0,
                  boxShadow: '0 2px 6px rgba(0,0,0,0.2)',
                }}
              >
                {user.name.charAt(0).toUpperCase()}
              </div>
              <div style={{ minWidth: 0 }}>
                <span
                  style={{
                    display: 'block',
                    fontSize: 13,
                    fontWeight: 600,
                    color: '#FFFFFF',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {user.name}
                </span>
                <span style={{ display: 'block', fontSize: 11, color: 'rgba(255, 255, 255, 0.65)' }}>
                  {user.role === 'SUPERADMIN' ? 'Super Admin' : user.role === 'ADMIN' ? 'Administrator' : 'User'}
                </span>
              </div>
            </div>
            <button
              onClick={handleLogout}
              title="Logout"
              style={{
                background: 'transparent',
                border: 'none',
                color: 'rgba(255, 255, 255, 0.7)',
                cursor: 'pointer',
                padding: 6,
                borderRadius: 6,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                transition: 'color 150ms ease-out',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = '#FFFFFF';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = 'rgba(255, 255, 255, 0.7)';
              }}
            >
              <LogOut size={16} />
            </button>
          </>
        ) : loading ? (
          <div style={{ width: '100%', textAlign: 'center', fontSize: 12, color: 'rgba(255, 255, 255, 0.7)', padding: '6px 0' }}>
            Memeriksa sesi…
          </div>
        ) : (
          <Link
            href="/login"
            onClick={onClose}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              width: '100%',
              fontSize: 12,
              fontWeight: 600,
              color: '#FFFFFF',
              textDecoration: 'none',
              padding: '6px 0',
            }}
          >
            <UserIcon size={14} />
            <span>Sign In / Login</span>
          </Link>
        )}
      </div>

      {updating && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            background: 'rgba(15, 23, 42, 0.9)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            textAlign: 'center',
            color: '#FFFFFF',
          }}
        >
          <RefreshCw
            size={36}
            style={{
              color: '#60A5FA',
              marginBottom: 16,
              animation: 'spin 1s linear infinite',
            }}
          />
          <h2 style={{ fontSize: 18, fontWeight: 700, margin: '0 0 8px' }}>
            Memperbarui Offline-Tagflow...
          </h2>
          <p style={{ fontSize: 13, color: '#CBD5E1', maxWidth: 420, margin: 0 }}>
            {updateMessage}
          </p>
        </div>
      )}
    </div>
  );
}
