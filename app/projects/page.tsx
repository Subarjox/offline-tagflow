'use client';

import { useState, useEffect, useCallback, useMemo, Fragment } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  FolderPlus,
  ArrowSquareOut,
  CaretLeft,
  CaretRight,
  PencilSimple,
  Trash,
  FloppyDisk,
  X,
  ShareNetwork,
  Copy,
  Lock,
  Globe,
  Key,
  Check,
  ArrowClockwise,
  FileText,
  FileCode,
  UploadSimple,
  Tag,
} from '@phosphor-icons/react';
import { Card, CardHeader, Button, Input, Badge } from '@/components/ui';
import ProjectTagPicker, { ProjectTagItem, getTagPalette } from '@/components/projects/ProjectTagPicker';

interface ProjectDocument {
  id: string;
  filename: string;
  file_type?: string | null;
  page_count?: number | null;
  status?: string | null;
  created_at?: string;
}

interface Project {
  id: string;
  name: string;
  description?: string | null;
  visibility: 'PUBLIC' | 'PRIVATE';
  share_code?: string | null;
  owner_id?: string | null;
  owner_name?: string | null;
  owner_email?: string | null;
  cloned_from_id?: string | null;
  document_count?: number;
  detection_count?: number;
  documents?: ProjectDocument[];
  tags?: ProjectTagItem[];
  created_at: string;
}

interface CurrentUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

export default function ProjectsPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [activeTab, setActiveTab] = useState<'my' | 'public'>('my');

  const [projects, setProjects] = useState<Project[]>([]);
  const [allTags, setAllTags] = useState<ProjectTagItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTagIds, setNewTagIds] = useState<string[]>([]);
  const [newVisibility, setNewVisibility] = useState<'PRIVATE' | 'PUBLIC'>('PRIVATE');
  const [filterTagId, setFilterTagId] = useState<string>('ALL');
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Edit State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editTagIds, setEditTagIds] = useState<string[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Clone State
  const [cloningId, setCloningId] = useState<string | null>(null);

  // Accordion State
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(new Set());

  const toggleExpandedProject = (projectId: string) => {
    setExpandedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  };

  // Share Modal State
  const [shareModalProject, setShareModalProject] = useState<Project | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [regeneratingCode, setRegeneratingCode] = useState(false);
  const [updatingVisibility, setUpdatingVisibility] = useState(false);

  // Join Code Modal State
  const [joinModalOpen, setJoinModalOpen] = useState(false);
  const [joinInputCode, setJoinInputCode] = useState('');
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinResult, setJoinResult] = useState<any>(null);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Load Current User
  useEffect(() => {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : { user: null }))
      .then((d) => {
        setCurrentUser(d.user);
        if (!d.user) {
          setActiveTab('public');
        }
      })
      .catch(() => setCurrentUser(null));
  }, []);

  const loadTags = useCallback(async () => {
    try {
      const r = await fetch('/api/project-tags');
      if (!r.ok) return;
      const data = await r.json();
      setAllTags(Array.isArray(data) ? data : []);
    } catch {
      // ignore tag fetch failure
    }
  }, []);

  // Load Projects based on Tab
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const url = activeTab === 'my' ? '/api/projects?filter=my' : '/api/projects?filter=public';
      const [projRes] = await Promise.all([fetch(url), loadTags()]);
      const data = await projRes.json();
      setProjects(Array.isArray(data) ? data : []);
    } catch {
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, [activeTab, loadTags]);

  useEffect(() => {
    setPage(1);
    load();
  }, [load]);

  useEffect(() => {
    setPage(1);
  }, [filterTagId]);

  const filteredProjects = useMemo(() => {
    if (filterTagId === 'ALL') return projects;
    return projects.filter((p) => (p.tags ?? []).some((t) => t.id === filterTagId));
  }, [projects, filterTagId]);

  const handleCreateTag = async (name: string): Promise<ProjectTagItem | null> => {
    try {
      const res = await fetch('/api/project-tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Gagal membuat tag');
        return null;
      }
      setAllTags((prev) => {
        if (prev.some((t) => t.id === data.id)) return prev;
        return [...prev, data].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      });
      return data as ProjectTagItem;
    } catch {
      setError('Gagal membuat tag baru');
      return null;
    }
  };

  const handleUpdateTag = async (id: string, name: string): Promise<ProjectTagItem | null> => {
    setError(null);
    try {
      const res = await fetch(`/api/project-tags/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Gagal mengubah nama tag');
        return null;
      }
      setAllTags((prev) =>
        prev
          .map((t) => (t.id === id ? data : t))
          .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      );
      setProjects((prev) =>
        prev.map((proj) => ({
          ...proj,
          tags: (proj.tags ?? []).map((t) => (t.id === id ? data : t)),
        }))
      );
      showSuccess(`Tag diubah menjadi "${data.name}"`);
      return data as ProjectTagItem;
    } catch {
      setError('Gagal mengubah nama tag');
      return null;
    }
  };

  const handleDeleteTag = async (id: string): Promise<boolean> => {
    setError(null);
    try {
      const res = await fetch(`/api/project-tags/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Gagal menghapus tag');
        return false;
      }
      setAllTags((prev) => prev.filter((t) => t.id !== id));
      setNewTagIds((prev) => prev.filter((tid) => tid !== id));
      setEditTagIds((prev) => prev.filter((tid) => tid !== id));
      setFilterTagId((prev) => (prev === id ? 'ALL' : prev));
      setProjects((prev) =>
        prev.map((proj) => ({
          ...proj,
          tags: (proj.tags ?? []).filter((t) => t.id !== id),
        }))
      );
      showSuccess(`Tag "${data.name || ''}" dihapus.`);
      return true;
    } catch {
      setError('Gagal menghapus tag');
      return false;
    }
  };

  const showSuccess = (msg: string) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(null), 3500);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const r = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          description: newDesc.trim() || null,
          visibility: newVisibility,
          tag_ids: newTagIds,
        }),
      });
      if (!r.ok) {
        const d = await r.json();
        throw new Error(d.error || 'Failed to create project');
      }
      setNewName('');
      setNewDesc('');
      setNewTagIds([]);
      showSuccess('Project created successfully!');
      await load();
    } catch (err: any) {
      setError(err.message || 'Failed to create project');
    } finally {
      setCreating(false);
    }
  };

  const handleEdit = (p: Project) => {
    setEditingId(p.id);
    setEditName(p.name);
    setEditDesc(p.description || '');
    setEditTagIds((p.tags ?? []).map((t) => t.id).slice(0, 3));
  };

  const handleSaveEdit = async () => {
    if (!editName.trim() || !editingId) return;
    setSavingEdit(true);
    setError(null);
    try {
      const r = await fetch(`/api/projects/${editingId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName.trim(),
          description: editDesc.trim(),
          tag_ids: editTagIds,
        }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setError(d.error || 'Gagal menyimpan perubahan project');
        return;
      }
      await load();
      setEditingId(null);
      showSuccess('Project updated!');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (p: Project) => {
    if (!confirm(`Delete project "${p.name}"? This will remove all associated documents and detections.`)) return;
    setDeletingId(p.id);
    try {
      await fetch(`/api/projects/${p.id}`, { method: 'DELETE' });
      await load();
      showSuccess('Project deleted.');
    } finally {
      setDeletingId(null);
    }
  };

  // Clone handler
  const handleClone = async (p: Project) => {
    if (!currentUser) {
      router.push('/login');
      return;
    }
    setCloningId(p.id);
    try {
      const res = await fetch(`/api/projects/${p.id}/clone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Clone failed');

      showSuccess(`Project "${p.name}" berhasil di-clone ke Private Workspace Anda!`);
      setActiveTab('my');
      await load();
    } catch (err: any) {
      alert(err.message || 'Gagal meng-clone project');
    } finally {
      setCloningId(null);
    }
  };

  // Share Code generation
  const handleRegenerateShareCode = async (projectId: string) => {
    setRegeneratingCode(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/share-code`, { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.share_code) {
        setShareModalProject((prev) => (prev ? { ...prev, share_code: data.share_code } : null));
        await load();
        showSuccess('New share code generated!');
      }
    } catch {
      alert('Gagal me-generate share code');
    } finally {
      setRegeneratingCode(false);
    }
  };

  // Toggle Project Visibility (Make Public / Make Private)
  const handleToggleVisibility = async (projectId: string, currentVis: 'PUBLIC' | 'PRIVATE') => {
    const nextVis = currentVis === 'PUBLIC' ? 'PRIVATE' : 'PUBLIC';
    setUpdatingVisibility(true);
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visibility: nextVis }),
      });
      if (res.ok) {
        setShareModalProject((prev) => (prev ? { ...prev, visibility: nextVis } : null));
        await load();
        showSuccess(`Project visibilitas diubah menjadi: ${nextVis}`);
      }
    } catch {
      alert('Gagal mengubah visibilitas project');
    } finally {
      setUpdatingVisibility(false);
    }
  };

  // Handle Join Code submit
  const handleJoinCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinInputCode.trim()) return;
    setJoinLoading(true);
    setJoinError(null);
    setJoinResult(null);

    try {
      const res = await fetch('/api/projects/join-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: joinInputCode.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kode tidak valid');
      setJoinResult(data);
    } catch (err: any) {
      setJoinError(err.message || 'Gagal mencari project via kode');
    } finally {
      setJoinLoading(false);
    }
  };

  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Header & Tabs */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16 }}>
        <div>
          <h1 style={{ fontSize: '28px', fontWeight: '700', color: 'var(--foreground)', marginBottom: '6px' }}>Projects</h1>
          <p style={{ fontSize: '14px', color: 'var(--foreground-muted)', margin: 0 }}>
            Kelola ruang kerja proyek P&ID, dokumen analitik, dan batch deteksi aset.
          </p>
        </div>

        {/* Action Header Buttons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={() => {
              setJoinModalOpen(true);
              setJoinInputCode('');
              setJoinError(null);
              setJoinResult(null);
            }}
            style={{
              padding: '8px 16px',
              borderRadius: 'var(--radius-md, 8px)',
              background: 'var(--surface-muted, #F1F5F9)',
              border: '1px solid var(--border)',
              color: 'var(--foreground)',
              fontSize: '13px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Key size={16} weight="bold" />
            <span>Join via Code</span>
          </button>
        </div>
      </div>

      {/* Success Notification */}
      {successMsg && (
        <div
          style={{
            padding: '10px 16px',
            background: 'var(--success-soft, #ECFDF5)',
            border: '1px solid var(--success, #10B981)',
            color: 'var(--success, #059669)',
            borderRadius: 'var(--radius-md, 8px)',
            fontSize: '13px',
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Check size={16} weight="bold" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Error Notification */}
      {error && (
        <div
          style={{
            padding: '10px 16px',
            background: 'var(--danger-soft, #FFE4E4)',
            border: '1px solid var(--danger, #D13451)',
            color: 'var(--danger, #D13451)',
            borderRadius: 'var(--radius-md, 8px)',
            fontSize: '13px',
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Tutup pesan error"
            style={{
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            <X size={14} weight="bold" />
          </button>
        </div>
      )}

      {/* Tabs: My Workspace (Private) vs Public Projects */}
      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid var(--border)', paddingBottom: '12px' }}>
        <button
          onClick={() => {
            setActiveTab('my');
            setEditingId(null);
          }}
          style={{
            padding: '8px 18px',
            borderRadius: 'var(--radius-md, 8px)',
            background: activeTab === 'my' ? 'var(--primary, #3451D1)' : 'transparent',
            color: activeTab === 'my' ? '#FFFFFF' : 'var(--foreground-muted)',
            border: 'none',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            transition: 'all 150ms ease-out',
          }}
        >
          <Lock size={15} weight={activeTab === 'my' ? 'bold' : 'regular'} />
          <span>My Workspace (Private)</span>
        </button>

        <button
          onClick={() => {
            setActiveTab('public');
            setEditingId(null);
          }}
          style={{
            padding: '8px 18px',
            borderRadius: 'var(--radius-md, 8px)',
            background: activeTab === 'public' ? 'var(--primary, #3451D1)' : 'transparent',
            color: activeTab === 'public' ? '#FFFFFF' : 'var(--foreground-muted)',
            border: 'none',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            transition: 'all 150ms ease-out',
          }}
        >
          <Globe size={15} weight={activeTab === 'public' ? 'bold' : 'regular'} />
          <span>Public Projects</span>
        </button>
      </div>

      {/* Create form (or prompt to re-authenticate if session missing) */}
      {currentUser ? (
        <Card>
          <CardHeader
            title="Create New Project"
            subtitle="Buat ruang kerja proyek baru untuk dokumen P&ID Anda."
          />
          <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: 12 }}>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <Input
                type="text"
                placeholder="Nama Project, cth. Refinery Unit 04 Upgrade"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                maxLength={120}
                style={{ flex: 2, minWidth: 220 }}
              />
              <Input
                type="text"
                placeholder="Deskripsi singkat (opsional)"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                maxLength={200}
                style={{ flex: 2.5, minWidth: 220 }}
              />
              <div style={{ flex: 2, minWidth: 230 }}>
                <ProjectTagPicker
                  availableTags={allTags}
                  selectedTagIds={newTagIds}
                  onChange={setNewTagIds}
                  onCreateTag={handleCreateTag}
                  onUpdateTag={handleUpdateTag}
                  onDeleteTag={handleDeleteTag}
                  maxTags={3}
                  disabled={creating}
                  placeholder="Tag project besar (maks 3)"
                />
              </div>
              <select
                value={newVisibility}
                onChange={(e) => setNewVisibility(e.target.value as any)}
                style={{
                  height: 44,
                  padding: '0 12px',
                  borderRadius: 'var(--radius-input, 10px)',
                  border: '1px solid var(--border)',
                  background: 'var(--surface-2, #F8FAFC)',
                  color: 'var(--foreground)',
                  fontSize: '13px',
                  fontWeight: 500,
                  cursor: 'pointer',
                  outline: 'none',
                }}
              >
                <option value="PRIVATE">🔒 Private (Hanya Saya)</option>
                <option value="PUBLIC">🌐 Public (Bisa dilihat semua)</option>
              </select>
              <Button
                type="submit"
                variant="primary"
                disabled={creating || !newName.trim()}
                style={{ height: 44, display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}
              >
                <FolderPlus size={16} weight="bold" />
                <span>{creating ? 'Creating…' : 'Create Project'}</span>
              </Button>
            </div>
          </form>
          {error && <p style={{ marginTop: '10px', fontSize: '13px', color: 'var(--danger)', margin: '8px 0 0' }}>{error}</p>}
        </Card>
      ) : (
        <Card>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--foreground)' }}>
                Sesi login tidak aktif
              </div>
              <div style={{ fontSize: 13, color: 'var(--foreground-muted)' }}>
                Silakan login ulang untuk membuat project baru atau mengakses project private Anda.
              </div>
            </div>
            <Link href="/login">
              <Button type="button" variant="primary">
                Login Sekarang
              </Button>
            </Link>
          </div>
        </Card>
      )}

      {/* Project list table */}
      <Card padding={0} style={{ overflow: 'hidden' }}>
        <div style={{ padding: '20px 24px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <CardHeader
            title={activeTab === 'my' ? 'My Private Projects' : 'Public Project Directory'}
            subtitle={
              activeTab === 'my'
                ? 'Proyek-proyek privat di workspace Anda. Anda dapat berbagi via share code atau publish ke public.'
                : 'Proyek publik referensi yang dapat dilihat semua orang. Anda dapat meng-clone proyek ke workspace pribadi Anda.'
            }
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Tag size={15} style={{ color: 'var(--foreground-muted)' }} />
            <select
              value={filterTagId}
              onChange={(e) => setFilterTagId(e.target.value)}
              aria-label="Filter berdasarkan tag"
              style={{
                height: 34,
                padding: '0 10px',
                borderRadius: 'var(--radius-md, 8px)',
                border: '1px solid var(--border)',
                background: 'var(--surface-2, #F8FAFC)',
                color: 'var(--foreground)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="ALL">Semua Tag ({projects.length})</option>
              {allTags.map((t) => (
                <option key={t.id} value={t.id}>
                  #{t.name}
                </option>
              ))}
            </select>
            {filterTagId !== 'ALL' && (
              <button
                type="button"
                onClick={() => setFilterTagId('ALL')}
                style={{
                  height: 34,
                  padding: '0 10px',
                  borderRadius: 'var(--radius-md, 8px)',
                  border: '1px solid var(--border)',
                  background: 'transparent',
                  color: 'var(--foreground-muted)',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div style={{ width: '100%', overflowX: 'auto' }} className="document-table-wrapper">
          <table style={{ width: '100%', fontSize: '13px', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--surface-2, #F8FAFC)', borderBottom: '1px solid var(--border)', borderTop: '1px solid var(--border)' }}>
                <th style={{ textAlign: 'left', padding: '14px 24px', fontSize: '12px', fontWeight: '600', color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Project Name
                </th>
                <th style={{ textAlign: 'left', padding: '14px 20px', fontSize: '12px', fontWeight: '600', color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Created By
                </th>
                <th style={{ textAlign: 'left', padding: '14px 20px', fontSize: '12px', fontWeight: '600', color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Scope
                </th>
                <th style={{ textAlign: 'left', padding: '14px 20px', fontSize: '12px', fontWeight: '600', color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Created
                </th>
                <th style={{ textAlign: 'right', padding: '14px 24px', fontSize: '12px', fontWeight: '600', color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} style={{ padding: 48, textAlign: 'center' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                      <div
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: '50%',
                          border: '3px solid var(--border)',
                          borderTopColor: 'var(--primary)',
                          animation: 'spin 1s linear infinite',
                        }}
                      />
                      <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--foreground)' }}>Loading projects...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredProjects.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--foreground-muted)' }}>
                    {filterTagId !== 'ALL'
                      ? 'Tidak ada project dengan tag yang dipilih.'
                      : activeTab === 'my'
                      ? 'Belum ada project private. Buat project baru di atas atau clone dari Public Projects.'
                      : 'Tidak ada project public.'}
                  </td>
                </tr>
              ) : (
                filteredProjects.slice((page - 1) * pageSize, page * pageSize).map((p) => {
                  const isOwner = currentUser && (p.owner_id === currentUser.id || currentUser.role === 'ADMIN' || currentUser.role === 'SUPERADMIN');
                  const isExpanded = expandedProjectIds.has(p.id);
                  const projectDocs = Array.isArray(p.documents) ? p.documents : [];
                  const projectTags = Array.isArray(p.tags) ? p.tags : [];
                  return (
                    <Fragment key={p.id}>
                    <tr
                      style={{
                        borderBottom: isExpanded ? 'none' : '1px solid var(--border)',
                        transition: 'background-color 150ms ease',
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'var(--surface-2, #F8FAFC)'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                    >
                      {/* Name, Accordion Toggle, Tags & Visibility */}
                      <td style={{ padding: '14px 24px', color: 'var(--foreground)' }}>
                        {editingId === p.id ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 420 }}>
                            <Input
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSaveEdit();
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                              autoFocus
                              maxLength={120}
                              placeholder="Nama project"
                              style={{ height: 36, padding: '6px 12px', fontSize: '13px' }}
                            />
                            <Input
                              type="text"
                              value={editDesc}
                              onChange={(e) => setEditDesc(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                              maxLength={200}
                              placeholder="Deskripsi singkat (opsional)"
                              style={{ height: 34, padding: '6px 12px', fontSize: '12px' }}
                            />
                            <ProjectTagPicker
                              inlinePanel
                              availableTags={allTags}
                              selectedTagIds={editTagIds}
                              onChange={setEditTagIds}
                              onCreateTag={handleCreateTag}
                              onUpdateTag={handleUpdateTag}
                              onDeleteTag={handleDeleteTag}
                              maxTags={3}
                              disabled={savingEdit}
                              placeholder="Tag project besar (maks 3)"
                            />
                          </div>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                            <button
                              type="button"
                              onClick={() => toggleExpandedProject(p.id)}
                              aria-expanded={isExpanded}
                              title={isExpanded ? 'Tutup daftar file' : 'Lihat daftar file PDF / DXF'}
                              style={{
                                width: 26,
                                height: 26,
                                marginTop: -1,
                                borderRadius: 7,
                                border: `1px solid ${isExpanded ? 'var(--primary)' : 'var(--border)'}`,
                                background: isExpanded ? 'var(--primary-soft, #EEF2FF)' : 'var(--surface, #FFFFFF)',
                                color: isExpanded ? 'var(--primary, #3451D1)' : 'var(--foreground-muted)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                flexShrink: 0,
                                transition: 'all 150ms ease',
                              }}
                            >
                              <CaretRight
                                size={13}
                                weight="bold"
                                style={{
                                  transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                                  transition: 'transform 150ms ease',
                                }}
                              />
                            </button>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 600, fontSize: '14px' }}>{p.name}</span>
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    background: p.visibility === 'PUBLIC' ? 'var(--success-soft, #ECFDF5)' : 'var(--surface-muted, #F1F5F9)',
                                    color: p.visibility === 'PUBLIC' ? 'var(--success, #059669)' : 'var(--foreground-muted)',
                                  }}
                                >
                                  {p.visibility === 'PUBLIC' ? <Globe size={11} /> : <Lock size={11} />}
                                  {p.visibility}
                                </span>
                              </div>
                              {p.description && (
                                <span style={{ fontSize: 12, color: 'var(--foreground-muted)' }}>{p.description}</span>
                              )}
                              {projectTags.length > 0 && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                                  {projectTags.map((tag) => {
                                    const palette = getTagPalette(tag.name);
                                    const isActiveFilter = filterTagId === tag.id;
                                    return (
                                      <button
                                        key={tag.id}
                                        type="button"
                                        onClick={() => setFilterTagId(isActiveFilter ? 'ALL' : tag.id)}
                                        title={isActiveFilter ? 'Klik untuk hapus filter tag' : `Filter project dengan tag "${tag.name}"`}
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 4,
                                          padding: '2px 8px',
                                          borderRadius: 999,
                                          border: `1px solid ${isActiveFilter ? 'var(--primary, #3451D1)' : palette.border}`,
                                          background: palette.bg,
                                          color: palette.text,
                                          fontSize: 11,
                                          fontWeight: 600,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        <Tag size={10} weight="bold" />
                                        <span>{tag.name}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Created By */}
                      <td style={{ padding: '14px 20px', color: 'var(--foreground)', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontWeight: 500 }}>{p.owner_name || 'Admin / System'}</span>
                          {isOwner && (
                            <span style={{ fontSize: 10, background: 'var(--primary, #3451D1)', color: '#FFFFFF', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>
                              YOU
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Scope Count */}
                      <td style={{ padding: '14px 20px', color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>
                        <span>{p.document_count ?? projectDocs.length} docs · {p.detection_count ?? 0} assets</span>
                      </td>

                      {/* Created Date */}
                      <td style={{ padding: '14px 20px', color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>
                        {new Date(p.created_at).toLocaleDateString()}
                      </td>

                      {/* Actions */}
                      <td style={{ padding: '14px 24px', textAlign: 'right' }}>
                        {editingId === p.id ? (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                            <Button
                              onClick={handleSaveEdit}
                              disabled={savingEdit || !editName.trim()}
                              style={{ height: 32, padding: '0 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                              <FloppyDisk size={14} weight="bold" /> {savingEdit ? 'Saving…' : 'Save'}
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => setEditingId(null)}
                              disabled={savingEdit}
                              style={{ height: 32, padding: '0 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                              <X size={14} weight="bold" /> Cancel
                            </Button>
                          </div>
                        ) : (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            <Link href={`/detection?project_id=${p.id}`} style={{ textDecoration: 'none' }}>
                              <Button style={{ height: 32, padding: '0 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <ArrowSquareOut size={13} weight="bold" /> Detection
                              </Button>
                            </Link>

                            {/* Clone Button (available on Public projects or other's project) */}
                            {(!isOwner || activeTab === 'public') && (
                              <Button
                                variant="secondary"
                                onClick={() => handleClone(p)}
                                disabled={cloningId === p.id}
                                title="Clone project ke private workspace Anda"
                                style={{ height: 32, padding: '0 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              >
                                <Copy size={13} weight="bold" />
                                {cloningId === p.id ? 'Cloning…' : 'Clone to Private'}
                              </Button>
                            )}

                            {/* Share button (for Owner) */}
                            {isOwner && (
                              <Button
                                variant="secondary"
                                onClick={() => {
                                  setShareModalProject(p);
                                  setCopiedCode(false);
                                }}
                                style={{ height: 32, padding: '0 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              >
                                <ShareNetwork size={13} weight="bold" /> Share
                              </Button>
                            )}

                            {isOwner && (
                              <Button
                                variant="secondary"
                                onClick={() => handleEdit(p)}
                                style={{ height: 32, padding: '0 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              >
                                <PencilSimple size={13} weight="bold" /> Edit
                              </Button>
                            )}

                            {isOwner && (
                              <button
                                type="button"
                                onClick={() => handleDelete(p)}
                                disabled={deletingId === p.id}
                                style={{
                                  height: 32,
                                  padding: '0 10px',
                                  fontSize: '12px',
                                  borderRadius: 'var(--radius-md, 8px)',
                                  border: '1px solid var(--border)',
                                  background: 'transparent',
                                  color: 'var(--danger)',
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                }}
                              >
                                <Trash size={13} weight="bold" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr style={{ background: 'var(--surface-2, #F8FAFC)', borderBottom: '1px solid var(--border)' }}>
                        <td colSpan={5} style={{ padding: '12px 24px 16px 32px' }}>
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 10,
                              padding: '12px 16px',
                              borderRadius: 'var(--radius-md, 10px)',
                              border: '1px solid var(--border)',
                              background: 'var(--surface, #FFFFFF)',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', paddingBottom: 4 }}>
                              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                Dokumen di Project ({projectDocs.length})
                              </span>
                              {isOwner && (
                                <Link href={`/documents?project_id=${p.id}`} style={{ textDecoration: 'none' }}>
                                  <Button
                                    variant="primary"
                                    style={{
                                      height: 38,
                                      padding: '0 16px',
                                      fontSize: 13,
                                      fontWeight: 600,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 7,
                                    }}
                                  >
                                    <UploadSimple size={15} weight="bold" />
                                    Upload / Kelola Dokumen
                                  </Button>
                                </Link>
                              )}
                            </div>

                            {projectDocs.length === 0 ? (
                              <div style={{ fontSize: 13, color: 'var(--foreground-muted)', padding: '6px 0' }}>
                                Belum ada file PDF atau DXF di project ini.
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4, paddingBottom: 4 }}>
                                {projectDocs.map((doc) => {
                                  const isDxf =
                                    doc.file_type?.toLowerCase() === 'dxf' ||
                                    doc.filename.toLowerCase().endsWith('.dxf');
                                  const docStatus = (doc.status || 'UPLOADED').toUpperCase();
                                  const statusTone =
                                    docStatus === 'DONE' || docStatus === 'READY'
                                      ? 'success'
                                      : docStatus === 'PROCESSING'
                                      ? 'info'
                                      : docStatus === 'FAILED'
                                      ? 'danger'
                                      : 'neutral';
                                  const statusLabel =
                                    docStatus === 'DONE' || docStatus === 'READY' ? 'Ready' : docStatus;

                                  return (
                                    <Link
                                      key={doc.id}
                                      href={`/detection?project_id=${p.id}&document_id=${doc.id}`}
                                      style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 12,
                                        padding: '10px 14px',
                                        borderRadius: 8,
                                        border: '1px solid var(--border)',
                                        background: 'var(--surface-2, #F8FAFC)',
                                        textDecoration: 'none',
                                        color: 'var(--foreground)',
                                        transition: 'border-color 150ms ease, background-color 150ms ease',
                                      }}
                                      onMouseEnter={(e) => {
                                        e.currentTarget.style.borderColor = 'var(--primary, #3451D1)';
                                        e.currentTarget.style.backgroundColor = 'var(--primary-soft, #EEF2FF)';
                                      }}
                                      onMouseLeave={(e) => {
                                        e.currentTarget.style.borderColor = 'var(--border)';
                                        e.currentTarget.style.backgroundColor = 'var(--surface-2, #F8FAFC)';
                                      }}
                                    >
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                                        <span style={{ color: 'var(--primary)', display: 'inline-flex', flexShrink: 0 }}>
                                          {isDxf ? <FileCode size={16} /> : <FileText size={16} />}
                                        </span>
                                        <span
                                          title={doc.filename}
                                          style={{
                                            fontSize: 13,
                                            fontWeight: 600,
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            whiteSpace: 'nowrap',
                                          }}
                                        >
                                          {doc.filename}
                                        </span>
                                        <Badge tone={isDxf ? 'info' : 'primary'}>
                                          {isDxf ? 'DXF' : 'PDF'}
                                        </Badge>
                                        <span style={{ fontSize: 12, color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>
                                          {isDxf ? 'Drawing' : `${doc.page_count ?? 1} hal`}
                                        </span>
                                        <Badge tone={statusTone}>{statusLabel}</Badge>
                                      </div>
                                      <span
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 4,
                                          fontSize: 12,
                                          fontWeight: 600,
                                          color: 'var(--primary, #3451D1)',
                                          whiteSpace: 'nowrap',
                                          flexShrink: 0,
                                        }}
                                      >
                                        Detection <ArrowSquareOut size={13} weight="bold" />
                                      </span>
                                    </Link>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {filteredProjects.length > pageSize && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 24px', borderTop: '1px solid var(--border)' }}>
            <span style={{ fontSize: '12px', color: 'var(--foreground-muted)' }}>
              Showing {(page - 1) * pageSize + 1} to {Math.min(page * pageSize, filteredProjects.length)} of {filteredProjects.length}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button variant="secondary" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} style={{ height: 30, padding: '0 8px' }}>
                <CaretLeft size={14} />
              </Button>
              <Button variant="secondary" onClick={() => setPage((p) => p + 1)} disabled={page * pageSize >= filteredProjects.length} style={{ height: 30, padding: '0 8px' }}>
                <CaretRight size={14} />
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Share Modal */}
      {shareModalProject && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 16,
          }}
          onClick={() => setShareModalProject(null)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 480,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-lg, 14px)',
              padding: '24px',
              boxShadow: '0 12px 36px rgba(0, 0, 0, 0.15)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShareNetwork size={20} style={{ color: 'var(--primary, #3451D1)' }} />
                <h3 style={{ fontSize: 18, fontWeight: 700, margin: 0, color: 'var(--foreground)' }}>
                  Share Project
                </h3>
              </div>
              <button
                onClick={() => setShareModalProject(null)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--foreground-muted)' }}
              >
                <X size={18} />
              </button>
            </div>

            <p style={{ fontSize: 13, color: 'var(--foreground-muted)', margin: '0 0 16px' }}>
              Proyek: <strong>{shareModalProject.name}</strong>
            </p>

            {/* Option 1: Share Code */}
            <div style={{ background: 'var(--surface-muted, #F8FAFC)', padding: 14, borderRadius: 10, border: '1px solid var(--border)', marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', color: 'var(--foreground-muted)', letterSpacing: '0.04em' }}>
                  1. Share Code
                </span>
                <button
                  type="button"
                  onClick={() => handleRegenerateShareCode(shareModalProject.id)}
                  disabled={regeneratingCode}
                  style={{
                    background: 'none',
                    border: 'none',
                    fontSize: 11,
                    color: 'var(--primary, #3451D1)',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <ArrowClockwise size={12} />
                  <span>{regeneratingCode ? 'Generating…' : 'Generate Baru'}</span>
                </button>
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  readOnly
                  value={shareModalProject.share_code || 'Belum ada kode'}
                  style={{
                    flex: 1,
                    height: 38,
                    padding: '0 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    fontFamily: 'monospace',
                    fontSize: 14,
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    color: 'var(--foreground)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    if (shareModalProject.share_code) {
                      navigator.clipboard.writeText(shareModalProject.share_code);
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 2000);
                    }
                  }}
                  style={{
                    height: 38,
                    padding: '0 14px',
                    borderRadius: 8,
                    background: copiedCode ? 'var(--success, #10B981)' : 'var(--primary, #3451D1)',
                    color: '#FFFFFF',
                    border: 'none',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  {copiedCode ? <Check size={14} weight="bold" /> : <Copy size={14} weight="bold" />}
                  <span>{copiedCode ? 'Tersalin' : 'Salin Kode'}</span>
                </button>
              </div>
              <p style={{ fontSize: 11, color: 'var(--foreground-muted)', margin: '6px 0 0' }}>
                Rekan Anda dapat memasukkan kode ini melalui tombol <strong>Join via Code</strong> untuk meng-clone proyek ke workspace mereka.
              </p>
            </div>

            {/* Option 2: Jadikan Public / Private */}
            <div style={{ background: 'var(--surface-muted, #F8FAFC)', padding: 14, borderRadius: 10, border: '1px solid var(--border)' }}>
              <span style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', color: 'var(--foreground-muted)', letterSpacing: '0.04em', display: 'block', marginBottom: 8 }}>
                2. Visibilitas Publik
              </span>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--foreground)', display: 'block' }}>
                    Status saat ini: {shareModalProject.visibility === 'PUBLIC' ? '🌐 Public' : '🔒 Private'}
                  </span>
                  <p style={{ fontSize: 11, color: 'var(--foreground-muted)', margin: '2px 0 0' }}>
                    {shareModalProject.visibility === 'PUBLIC'
                      ? 'Proyek ini dapat dilihat oleh semua pengguna pada tab Public Projects.'
                      : 'Hanya Anda yang dapat melihat proyek ini.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleVisibility(shareModalProject.id, shareModalProject.visibility)}
                  disabled={updatingVisibility}
                  style={{
                    height: 36,
                    padding: '0 14px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: shareModalProject.visibility === 'PUBLIC' ? 'var(--surface)' : 'var(--success, #10B981)',
                    color: shareModalProject.visibility === 'PUBLIC' ? 'var(--foreground)' : '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {updatingVisibility
                    ? 'Updating…'
                    : shareModalProject.visibility === 'PUBLIC'
                    ? 'Ubah ke Private'
                    : 'Jadikan Public'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Join via Code Modal */}
      {joinModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 16,
          }}
          onClick={() => setJoinModalOpen(false)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 440,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-lg, 14px)',
              padding: '24px',
              boxShadow: '0 12px 36px rgba(0, 0, 0, 0.15)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Key size={20} style={{ color: 'var(--primary, #3451D1)' }} />
                <h3 style={{ fontSize: 18, fontWeight: 700, margin: 0, color: 'var(--foreground)' }}>
                  Join Project via Share Code
                </h3>
              </div>
              <button
                onClick={() => setJoinModalOpen(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--foreground-muted)' }}
              >
                <X size={18} />
              </button>
            </div>

            <p style={{ fontSize: 13, color: 'var(--foreground-muted)', margin: '0 0 16px' }}>
              Masukkan kode unik yang dibagikan oleh pemilik proyek (contoh: <code>PRJ-A8K2</code>).
            </p>

            <form onSubmit={handleJoinCodeSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <Input
                type="text"
                placeholder="cth. PRJ-XXXX"
                value={joinInputCode}
                onChange={(e) => setJoinInputCode(e.target.value.toUpperCase())}
                style={{ fontFamily: 'monospace', fontSize: 14, fontWeight: 600, letterSpacing: '0.06em' }}
                autoFocus
              />
              <Button type="submit" disabled={joinLoading || !joinInputCode.trim()}>
                {joinLoading ? 'Mencari project…' : 'Cari & Buka Project'}
              </Button>
            </form>

            {joinError && (
              <p style={{ marginTop: 12, fontSize: 13, color: 'var(--danger)', margin: '10px 0 0' }}>{joinError}</p>
            )}

            {joinResult && (
              <div style={{ marginTop: 16, padding: 14, borderRadius: 10, background: 'var(--surface-muted, #F8FAFC)', border: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--foreground)', display: 'block' }}>
                  {joinResult.name}
                </span>
                <span style={{ fontSize: 12, color: 'var(--foreground-muted)', display: 'block', margin: '2px 0 12px' }}>
                  Dibuat oleh: {joinResult.owner_name || 'Admin'}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    onClick={async () => {
                      setJoinModalOpen(false);
                      await handleClone({ id: joinResult.id, name: joinResult.name } as any);
                    }}
                    style={{ flex: 1, fontSize: 12 }}
                  >
                    Clone ke Workspace Saya
                  </Button>
                  <Link href={`/detection?project_id=${joinResult.id}`} style={{ textDecoration: 'none' }}>
                    <Button variant="secondary" style={{ fontSize: 12 }}>
                      Buka Deteksi
                    </Button>
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
