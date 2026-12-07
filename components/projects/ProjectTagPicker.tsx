'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Tag, Plus, X, Check, PencilSimple, Trash } from '@phosphor-icons/react';

export interface ProjectTagItem {
  id: string;
  name: string;
  color?: string | null;
}

const TAG_PALETTE = [
  { bg: '#EEF2FF', border: '#C7D2FE', text: '#3730A3' },
  { bg: '#ECFDF5', border: '#A7F3D0', text: '#065F46' },
  { bg: '#FFF7ED', border: '#FED7AA', text: '#9A3412' },
  { bg: '#F0F9FF', border: '#BAE6FD', text: '#075985' },
  { bg: '#FDF2F8', border: '#FBCFE8', text: '#9D174D' },
  { bg: '#FEFCE8', border: '#FEF08A', text: '#854D0E' },
  { bg: '#F5F3FF', border: '#DDD6FE', text: '#5B21B6' },
];

export function getTagPalette(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return TAG_PALETTE[hash % TAG_PALETTE.length];
}

interface ProjectTagPickerProps {
  availableTags: ProjectTagItem[];
  selectedTagIds: string[];
  onChange: (nextIds: string[]) => void;
  onCreateTag: (name: string) => Promise<ProjectTagItem | null>;
  onUpdateTag?: (id: string, name: string) => Promise<ProjectTagItem | null>;
  onDeleteTag?: (id: string) => Promise<boolean>;
  maxTags?: number;
  disabled?: boolean;
  inlinePanel?: boolean;
  placeholder?: string;
}

export default function ProjectTagPicker({
  availableTags,
  selectedTagIds,
  onChange,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
  maxTags = 3,
  disabled = false,
  inlinePanel = false,
  placeholder = 'Pilih / tambah tag (maks 3)',
}: ProjectTagPickerProps) {
  const [open, setOpen] = useState(inlinePanel);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [editingTagName, setEditingTagName] = useState('');
  const [savingTagId, setSavingTagId] = useState<string | null>(null);
  const [deletingTagId, setDeletingTagId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (inlinePanel) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [inlinePanel]);

  const selectedSet = useMemo(() => new Set(selectedTagIds), [selectedTagIds]);
  const selectedTags = useMemo(
    () =>
      selectedTagIds
        .map((id) => availableTags.find((t) => t.id === id))
        .filter((t): t is ProjectTagItem => Boolean(t)),
    [availableTags, selectedTagIds]
  );

  const normalizedQuery = query.trim().toLowerCase();
  const filteredTags = useMemo(() => {
    if (!normalizedQuery) return availableTags;
    return availableTags.filter((t) => t.name.toLowerCase().includes(normalizedQuery));
  }, [availableTags, normalizedQuery]);

  const exactMatchExists = useMemo(
    () => availableTags.some((t) => t.name.trim().toLowerCase() === normalizedQuery),
    [availableTags, normalizedQuery]
  );

  const limitReached = selectedTagIds.length >= maxTags;
  const canCreateNew = Boolean(query.trim()) && !exactMatchExists && query.trim().length <= 40;

  const toggleTag = (tagId: string) => {
    if (disabled) return;
    if (selectedSet.has(tagId)) {
      onChange(selectedTagIds.filter((id) => id !== tagId));
      return;
    }
    if (limitReached) return;
    onChange([...selectedTagIds, tagId]);
  };

  const handleCreate = async () => {
    const trimmed = query.trim();
    if (!trimmed || creating || !canCreateNew) return;
    setCreating(true);
    try {
      const created = await onCreateTag(trimmed);
      if (created) {
        setQuery('');
        if (!selectedSet.has(created.id) && !limitReached) {
          onChange([...selectedTagIds, created.id]);
        }
      }
    } finally {
      setCreating(false);
    }
  };

  const panelContent = (
    <div
      style={{
        marginTop: inlinePanel ? 6 : 0,
        padding: 10,
        borderRadius: 'var(--radius-md, 10px)',
        border: '1px solid var(--border)',
        background: 'var(--surface, #FFFFFF)',
        boxShadow: inlinePanel ? 'none' : '0 10px 28px rgba(15, 23, 42, 0.14)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (canCreateNew && !limitReached) {
                void handleCreate();
              } else if (filteredTags.length === 1) {
                toggleTag(filteredTags[0].id);
                setQuery('');
              }
            }
          }}
          placeholder="Cari atau ketik nama tag baru..."
          maxLength={40}
          disabled={disabled || creating}
          style={{
            flex: 1,
            height: 32,
            padding: '0 10px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface-2, #F8FAFC)',
            color: 'var(--foreground)',
            fontSize: 12,
            outline: 'none',
          }}
        />
        <span style={{ fontSize: 11, fontWeight: 600, color: limitReached ? 'var(--warning, #D97706)' : 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>
          {selectedTagIds.length}/{maxTags}
        </span>
      </div>

      {canCreateNew && (
        <button
          type="button"
          onClick={() => void handleCreate()}
          disabled={creating || limitReached}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 10px',
            borderRadius: 8,
            border: '1px dashed var(--primary, #3451D1)',
            background: 'var(--primary-soft, #EEF2FF)',
            color: 'var(--primary, #3451D1)',
            fontSize: 12,
            fontWeight: 600,
            cursor: creating || limitReached ? 'not-allowed' : 'pointer',
            opacity: limitReached ? 0.55 : 1,
            textAlign: 'left',
          }}
        >
          <Plus size={13} weight="bold" />
          <span>
            {creating
              ? 'Membuat tag...'
              : limitReached
              ? `Maksimal ${maxTags} tag per project`
              : `Buat tag baru "${query.trim()}"`}
          </span>
        </button>
      )}

      <div style={{ maxHeight: 170, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {filteredTags.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--foreground-muted)', padding: '6px 4px' }}>
            {availableTags.length === 0
              ? 'Belum ada tag. Ketik nama tag di atas lalu tekan Enter.'
              : 'Tag tidak ditemukan.'}
          </div>
        ) : (
          filteredTags.map((tag) => {
            const checked = selectedSet.has(tag.id);
            const itemDisabled = !checked && limitReached;
            const palette = getTagPalette(tag.name);
            const isEditingThis = editingTagId === tag.id;
            const isBusy = savingTagId === tag.id || deletingTagId === tag.id;

            if (isEditingThis) {
              return (
                <div
                  key={tag.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 4px',
                    borderRadius: 7,
                    background: 'var(--surface-2, #F8FAFC)',
                  }}
                >
                  <input
                    type="text"
                    value={editingTagName}
                    onChange={(e) => setEditingTagName(e.target.value)}
                    onKeyDown={async (e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (!onUpdateTag || !editingTagName.trim() || isBusy) return;
                        setSavingTagId(tag.id);
                        try {
                          const updated = await onUpdateTag(tag.id, editingTagName.trim());
                          if (updated) {
                            setEditingTagId(null);
                            setEditingTagName('');
                          }
                        } finally {
                          setSavingTagId(null);
                        }
                      } else if (e.key === 'Escape') {
                        setEditingTagId(null);
                        setEditingTagName('');
                      }
                    }}
                    autoFocus
                    maxLength={40}
                    disabled={isBusy}
                    style={{
                      flex: 1,
                      height: 28,
                      padding: '0 8px',
                      borderRadius: 6,
                      border: '1px solid var(--primary, #3451D1)',
                      background: 'var(--surface, #FFFFFF)',
                      color: 'var(--foreground)',
                      fontSize: 12,
                      outline: 'none',
                    }}
                  />
                  <button
                    type="button"
                    disabled={isBusy || !editingTagName.trim()}
                    onClick={async () => {
                      if (!onUpdateTag || !editingTagName.trim()) return;
                      setSavingTagId(tag.id);
                      try {
                        const updated = await onUpdateTag(tag.id, editingTagName.trim());
                        if (updated) {
                          setEditingTagId(null);
                          setEditingTagName('');
                        }
                      } finally {
                        setSavingTagId(null);
                      }
                    }}
                    title="Simpan nama tag"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 6,
                      border: 'none',
                      background: 'var(--primary, #3451D1)',
                      color: '#FFFFFF',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: isBusy || !editingTagName.trim() ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <Check size={12} weight="bold" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setEditingTagId(null);
                      setEditingTagName('');
                    }}
                    title="Batal edit tag"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      background: 'var(--surface, #FFFFFF)',
                      color: 'var(--foreground-muted)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <X size={12} weight="bold" />
                  </button>
                </div>
              );
            }

            return (
              <div
                key={tag.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  borderRadius: 7,
                  background: checked ? 'var(--surface-2, #F8FAFC)' : 'transparent',
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleTag(tag.id)}
                  disabled={itemDisabled || isBusy}
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: 7,
                    border: '1px solid transparent',
                    background: 'transparent',
                    cursor: itemDisabled || isBusy ? 'not-allowed' : 'pointer',
                    opacity: itemDisabled ? 0.45 : 1,
                    textAlign: 'left',
                    minWidth: 0,
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '2px 8px',
                      borderRadius: 999,
                      border: `1px solid ${palette.border}`,
                      background: palette.bg,
                      color: palette.text,
                      fontSize: 11,
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <Tag size={11} weight="bold" />
                    {tag.name}
                  </span>
                  {checked && <Check size={14} weight="bold" style={{ color: 'var(--primary, #3451D1)', flexShrink: 0 }} />}
                </button>
                {onUpdateTag && !disabled && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setEditingTagId(tag.id);
                      setEditingTagName(tag.name);
                    }}
                    title={`Edit tag "${tag.name}"`}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 6,
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--foreground-muted)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: isBusy ? 'not-allowed' : 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    <PencilSimple size={13} weight="bold" />
                  </button>
                )}
                {onDeleteTag && !disabled && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={async () => {
                      if (!confirm(`Hapus tag "${tag.name}"? Tag ini akan dilepas dari semua project.`)) return;
                      setDeletingTagId(tag.id);
                      try {
                        await onDeleteTag(tag.id);
                      } finally {
                        setDeletingTagId(null);
                      }
                    }}
                    title={`Hapus tag "${tag.name}"`}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 6,
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--danger, #D13451)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: isBusy ? 'not-allowed' : 'pointer',
                      opacity: isBusy ? 0.5 : 1,
                      flexShrink: 0,
                    }}
                  >
                    <Trash size={13} weight="bold" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div ref={containerRef} style={{ position: 'relative', minWidth: inlinePanel ? 240 : 230 }}>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        onClick={() => {
          if (!disabled && !inlinePanel) setOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (!disabled && !inlinePanel && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen((prev) => !prev);
          }
        }}
        style={{
          minHeight: inlinePanel ? 38 : 44,
          padding: '4px 10px',
          borderRadius: 'var(--radius-input, 10px)',
          border: `1px solid ${open && !inlinePanel ? 'var(--primary, #3451D1)' : 'var(--border)'}`,
          background: 'var(--surface-2, #F8FAFC)',
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 5,
          boxSizing: 'border-box',
          cursor: disabled ? 'not-allowed' : inlinePanel ? 'default' : 'pointer',
        }}
      >
        {selectedTags.length === 0 ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--foreground-muted)' }}>
            <Tag size={14} />
            <span>{placeholder}</span>
          </span>
        ) : (
          selectedTags.map((tag) => {
            const palette = getTagPalette(tag.name);
            return (
              <span
                key={tag.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 7px',
                  borderRadius: 999,
                  border: `1px solid ${palette.border}`,
                  background: palette.bg,
                  color: palette.text,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                <span>{tag.name}</span>
                {!disabled && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onChange(selectedTagIds.filter((id) => id !== tag.id));
                    }}
                    title={`Hapus tag ${tag.name}`}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      cursor: 'pointer',
                      color: 'inherit',
                    }}
                  >
                    <X size={11} weight="bold" />
                  </button>
                )}
              </span>
            );
          })
        )}
      </div>

      {open && !inlinePanel && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            right: 0,
            minWidth: 270,
            zIndex: 50,
          }}
        >
          {panelContent}
        </div>
      )}

      {inlinePanel && panelContent}
    </div>
  );
}
