'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
  durationMs: number;
}

type ToastListener = (item: ToastItem) => void;

const listeners = new Set<ToastListener>();

function emitToast(tone: ToastTone, message: string, durationMs?: number) {
  const item: ToastItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    tone,
    message,
    durationMs: durationMs ?? (tone === 'error' ? 5500 : 3500),
  };
  listeners.forEach((fn) => fn(item));
}

export const toast = {
  success: (message: string, durationMs?: number) => emitToast('success', message, durationMs),
  error: (message: string, durationMs?: number) => emitToast('error', message, durationMs),
  info: (message: string, durationMs?: number) => emitToast('info', message, durationMs),
};

const TONE_STYLES: Record<ToastTone, { border: string; accent: string; bg: string }> = {
  success: {
    border: 'rgba(16, 185, 129, 0.45)',
    accent: '#10b981',
    bg: 'var(--surface, #ffffff)',
  },
  error: {
    border: 'rgba(239, 68, 68, 0.5)',
    accent: '#ef4444',
    bg: 'var(--surface, #ffffff)',
  },
  info: {
    border: 'rgba(59, 130, 246, 0.45)',
    accent: '#3b82f6',
    bg: 'var(--surface, #ffffff)',
  },
};

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    const onToast: ToastListener = (item) => {
      setItems((prev) => [...prev.slice(-3), item]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((x) => x.id !== item.id));
      }, item.durationMs);
    };
    listeners.add(onToast);
    return () => {
      listeners.delete(onToast);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      style={{
        position: 'fixed',
        right: 20,
        bottom: 20,
        zIndex: 9999,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        maxWidth: 380,
        pointerEvents: 'none',
      }}
    >
      {items.map((item) => {
        const tone = TONE_STYLES[item.tone];
        const Icon =
          item.tone === 'success' ? CheckCircle2 : item.tone === 'error' ? AlertCircle : Info;
        return (
          <div
            key={item.id}
            role="status"
            style={{
              pointerEvents: 'auto',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              padding: '12px 14px',
              borderRadius: 12,
              background: tone.bg,
              border: `1px solid ${tone.border}`,
              borderLeft: `4px solid ${tone.accent}`,
              boxShadow: '0 10px 28px rgba(0, 0, 0, 0.18)',
              color: 'var(--foreground)',
              fontSize: 13,
              fontWeight: 500,
              lineHeight: 1.4,
            }}
          >
            <Icon size={18} color={tone.accent} style={{ flexShrink: 0, marginTop: 1 }} />
            <span style={{ flex: 1 }}>{item.message}</span>
            <button
              type="button"
              onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
              aria-label="Tutup notifikasi"
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--foreground-muted)',
                cursor: 'pointer',
                padding: 2,
                display: 'inline-flex',
                alignItems: 'center',
                flexShrink: 0,
              }}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
