import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  Archive,
  Check,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  File as FileIcon,
  FileText,
  FolderLock,
  Image as ImageIcon,
  Lock,
  LogOut,
  Music,
  RotateCcw,
  Search,
  Share2,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  clearFolderSession,
  deleteCloudFolder,
  deleteVaultFile,
  formatBytes,
  formatShortDate,
  getFolderMeta,
  getFolderSession,
  listFolderFiles,
  PublicFolderItem,
  renameCloudFolder,
  renameVaultFile,
  signFileAccessUrl,
  unlockFolder,
  uploadFileResumable,
  UploadProgressInfo,
  VaultFileItem,
} from '../services/vaultApi';
import { TopProgressBar } from './TopProgressBar';

interface FolderExplorerModalProps {
  folderId: string;
  onClose: () => void;
  onFolderChanged: () => void;
  onSearchFolders?: () => void;
  getShareUrl: (slugOrId: string) => string;
}

interface ActiveUploadRow {
  localId: string;
  name: string;
  file: File;
  progress: UploadProgressInfo;
}

type CategoryKey = 'images' | 'videos' | 'audio' | 'documents' | 'other';

function getFileCategory(mime: string, name: string): CategoryKey {
  const m = (mime || '').toLowerCase();
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (m.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'].includes(ext)) {
    return 'images';
  }
  if (m.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv', 'avi'].includes(ext)) {
    return 'videos';
  }
  if (m.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'].includes(ext)) {
    return 'audio';
  }
  if (
    m === 'application/pdf' ||
    m.startsWith('text/') ||
    m === 'application/json' ||
    m.includes('wordprocessingml') ||
    m.includes('spreadsheetml') ||
    m.includes('presentationml') ||
    m === 'application/msword' ||
    ['pdf', 'txt', 'csv', 'md', 'json', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)
  ) {
    return 'documents';
  }
  return 'other';
}

const CATEGORY_META: Record<CategoryKey, { label: string; Icon: React.FC<{ className?: string }> }> = {
  images: { label: 'Images', Icon: ImageIcon },
  videos: { label: 'Videos', Icon: Video },
  audio: { label: 'Audio', Icon: Music },
  documents: { label: 'Documents', Icon: FileText },
  other: { label: 'Other Files', Icon: Archive },
};

function isPreviewableMime(mime: string): boolean {
  return (
    mime.startsWith('image/') ||
    mime.startsWith('video/') ||
    mime.startsWith('audio/') ||
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    mime === 'application/json'
  );
}

export const FolderExplorerModal: React.FC<FolderExplorerModalProps> = ({
  folderId,
  onClose,
  onFolderChanged,
  onSearchFolders,
  getShareUrl,
}) => {
  const [meta, setMeta] = useState<PublicFolderItem | null>(null);
  const [metaError, setMetaError] = useState('');
  const [isLoadingMeta, setIsLoadingMeta] = useState(true);

  const canonicalId = meta?.id || folderId;

  const [session, setSession] = useState<{ token: string; role: 'visitor' | 'creator'; staticOnly?: boolean } | null>(() =>
    getFolderSession(folderId)
  );

  // Unlock screen state
  const [secretInput, setSecretInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [isUnlocking, setIsUnlocking] = useState(false);

  // Unlocked folder explorer state
  const [files, setFiles] = useState<VaultFileItem[]>([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState('');
  const [fileSearch, setFileSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'all' | CategoryKey>('all');

  // Top-right Share popover
  const [showShareBox, setShowShareBox] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Preview Modal state
  const [previewFile, setPreviewFile] = useState<{
    file: VaultFileItem;
    url: string;
    textContent?: string;
  } | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Rename / Delete state (files + folder display name)
  const [isRenamingFolder, setIsRenamingFolder] = useState(false);
  const [folderRenameValue, setFolderRenameValue] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmTrashId, setConfirmTrashId] = useState<string | null>(null);
  const [showDeleteFolderConfirm, setShowDeleteFolderConfirm] = useState(false);

  const [uploads, setUploads] = useState<ActiveUploadRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(fileSearch), 220);
    return () => clearTimeout(t);
  }, [fileSearch]);

  const loadMeta = useCallback(async () => {
    setIsLoadingMeta(true);
    setMetaError('');
    try {
      const data = await getFolderMeta(folderId);
      setMeta(data.folder);
      const sess = getFolderSession(data.folder.id) || getFolderSession(folderId);
      setSession(sess);
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : 'Folder unavailable.');
    } finally {
      setIsLoadingMeta(false);
    }
  }, [folderId]);

  const loadFiles = useCallback(async () => {
    const curr = getFolderSession(canonicalId);
    if (!curr) {
      setSession(null);
      return;
    }
    setIsLoadingFiles(true);
    setFilesError('');
    try {
      const data = await listFolderFiles(canonicalId, {
        search: debouncedSearch,
        sort: 'newest',
      });
      setMeta(data.folder);
      setFiles(data.files);
      setSession(getFolderSession(canonicalId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load files.';
      setFilesError(msg);
      if (!getFolderSession(canonicalId)) {
        setSession(null);
      }
    } finally {
      setIsLoadingFiles(false);
    }
  }, [canonicalId, debouncedSearch]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    if (session) {
      loadFiles();
    }
  }, [session, loadFiles]);

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secretInput.trim() || isUnlocking) return;
    setUnlockError('');
    setIsUnlocking(true);
    try {
      const res = await unlockFolder(canonicalId, secretInput, 'visitor');
      setMeta(res.folder);
      setSession(getFolderSession(res.folder.id) || { token: res.sessionToken, role: res.role });
      setSecretInput('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Incorrect password.';
      if (meta?.staticFallback && (msg.includes('unreachable') || msg.includes('Failed to fetch'))) {
        setUnlockError('File vault backend is currently offline on this static host. Please open from the live backend URL or try again.');
      } else {
        setUnlockError(msg);
      }
    } finally {
      setIsUnlocking(false);
    }
  };

  const runSingleUpload = async (localId: string, file: File) => {
    setUploads((prev) =>
      prev.map((u) =>
        u.localId === localId
          ? { ...u, progress: { loadedBytes: 0, totalBytes: file.size, percent: 2, status: 'hashing' } }
          : u
      )
    );
    try {
      await uploadFileResumable(canonicalId, file, (progress) => {
        setUploads((prev) => prev.map((u) => (u.localId === localId ? { ...u, progress } : u)));
      });
      await loadFiles();
      onFolderChanged();
      setTimeout(() => {
        setUploads((prev) => prev.filter((u) => u.localId !== localId));
      }, 1200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setUploads((prev) =>
        prev.map((u) =>
          u.localId === localId
            ? { ...u, progress: { loadedBytes: 0, totalBytes: file.size, percent: 0, status: 'error', error: msg } }
            : u
        )
      );
    }
  };

  const handleUploadFiles = async (incomingFiles: FileList | File[]) => {
    if (!session) return;
    const list = Array.from(incomingFiles);
    setActionBanner(null);

    for (const file of list) {
      const localId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setUploads((prev) => [
        ...prev,
        {
          localId,
          name: file.name,
          file,
          progress: { loadedBytes: 0, totalBytes: file.size, percent: 2, status: 'hashing' },
        },
      ]);
      await runSingleUpload(localId, file);
    }
  };

  const handleRetryUpload = async (row: ActiveUploadRow) => {
    await runSingleUpload(row.localId, row.file);
  };

  const handleOpenPreview = async (file: VaultFileItem) => {
    setActionBusyId(file.id);
    setActionBanner(null);
    try {
      const signed = await signFileAccessUrl(canonicalId, file.id, 'preview');
      let textContent: string | undefined;
      if (file.mimeType.startsWith('text/') || file.mimeType === 'application/json') {
        const textRes = await fetch(signed.url);
        if (textRes.ok) {
          textContent = await textRes.text();
        }
      }
      setPreviewFile({ file, url: signed.url, textContent });
    } catch (err) {
      setActionBanner({ type: 'err', text: err instanceof Error ? err.message : 'Unable to preview file.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDownloadFile = async (file: VaultFileItem) => {
    setActionBusyId(file.id);
    setActionBanner(null);
    try {
      const signed = await signFileAccessUrl(canonicalId, file.id, 'download');
      const a = document.createElement('a');
      a.href = signed.url;
      a.download = signed.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      setActionBanner({ type: 'err', text: err instanceof Error ? err.message : 'Download failed.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleFolderRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderRenameValue.trim();
    if (trimmed.length < 2 || actionBusyId === 'folder-rename') return;
    setActionBusyId('folder-rename');
    setActionBanner(null);
    try {
      const res = await renameCloudFolder(canonicalId, trimmed);
      setMeta((prev) => (prev ? { ...prev, name: res.folder.name } : res.folder));
      setIsRenamingFolder(false);
      onFolderChanged();
      setActionBanner({ type: 'ok', text: 'Folder renamed. Permanent link stays unchanged.' });
    } catch (err) {
      setActionBanner({ type: 'err', text: err instanceof Error ? err.message : 'Could not rename folder.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRenameSubmit = async (fileId: string) => {
    if (!renameValue.trim()) return;
    setActionBusyId(fileId);
    setActionBanner(null);
    try {
      await renameVaultFile(canonicalId, fileId, renameValue.trim());
      setRenamingId(null);
      setRenameValue('');
      await loadFiles();
      setActionBanner({ type: 'ok', text: 'File renamed.' });
    } catch (err) {
      setActionBanner({ type: 'err', text: err instanceof Error ? err.message : 'Rename failed.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleMoveToTrash = async (fileId: string) => {
    setActionBusyId(fileId);
    setActionBanner(null);
    try {
      await deleteVaultFile(canonicalId, fileId, false);
      setConfirmTrashId(null);
      await loadFiles();
      onFolderChanged();
      setActionBanner({ type: 'ok', text: 'File removed.' });
    } catch (err) {
      setActionBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to remove file.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDeleteFolder = async () => {
    try {
      await deleteCloudFolder(canonicalId);
      onFolderChanged();
      onClose();
    } catch (err) {
      setActionBanner({ type: 'err', text: err instanceof Error ? err.message : 'Could not delete folder.' });
    }
  };

  // Auto-categorize files into Images, Videos, Audio, Documents, Other
  const categorizedFiles = useMemo(() => {
    const groups: Record<CategoryKey, VaultFileItem[]> = {
      images: [],
      videos: [],
      audio: [],
      documents: [],
      other: [],
    };
    for (const f of files) {
      const cat = getFileCategory(f.mimeType, f.name);
      groups[cat].push(f);
    }
    return groups;
  }, [files]);

  const activeCategoryKeys = useMemo(
    () => (['images', 'videos', 'audio', 'documents', 'other'] as CategoryKey[]).filter((k) => categorizedFiles[k].length > 0),
    [categorizedFiles]
  );

  const visibleCategoryKeys =
    selectedCategory === 'all'
      ? activeCategoryKeys
      : activeCategoryKeys.filter((k) => k === selectedCategory);

  const shareUrl = getShareUrl(meta?.slug || canonicalId);
  const usedBytes = meta?.usedBytes ?? files.reduce((acc, f) => acc + f.sizeBytes, 0);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/45 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Folder Explorer"
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="liquid-glass-menu relative w-full max-w-[760px] max-h-[92vh] overflow-y-auto rounded-[28px] p-5 sm:p-6 shadow-[0_24px_56px_-12px_rgba(65,45,20,0.42)] flex flex-col gap-4 text-left overflow-x-hidden"
      >
        <TopProgressBar
          active={isLoadingMeta || isUnlocking || isLoadingFiles || Boolean(actionBusyId)}
        />
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Top Header with Folder Name, Inline Rename, Share & Close Button */}
        <div className="flex items-start justify-between gap-3 border-b border-[#a68d6a]/25 pb-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="h-10 w-10 rounded-xl bg-[#2c1708] text-[#fffaf2] flex items-center justify-center shrink-0 shadow-sm">
              <FolderLock className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              {isRenamingFolder && session ? (
                <form onSubmit={handleFolderRenameSubmit} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    autoFocus
                    maxLength={80}
                    value={folderRenameValue}
                    onChange={(e) => setFolderRenameValue(e.target.value)}
                    className="flex-1 min-w-0 px-2.5 py-1 rounded-lg bg-white border border-[#593e28] text-sm font-bold text-[#241407] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={actionBusyId === 'folder-rename'}
                    className="py-1 px-2.5 rounded-lg bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer shrink-0"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsRenamingFolder(false)}
                    className="py-1 px-2 rounded-lg bg-white text-xs font-bold text-[#593e28] cursor-pointer shrink-0"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="flex items-center gap-1.5 min-w-0">
                  <h2 className="font-['Outfit',sans-serif] font-extrabold text-base sm:text-lg text-[#241407] leading-tight truncate">
                    {meta?.name || 'Cloud Folder'}
                  </h2>
                  {meta && session && (
                    <button
                      type="button"
                      onClick={() => {
                        setFolderRenameValue(meta.name);
                        setIsRenamingFolder(true);
                      }}
                      title="Rename folder (keeps link)"
                      aria-label="Rename folder"
                      className="p-1 rounded-lg text-[#6d5138] hover:text-[#2c1708] hover:bg-white/80 cursor-pointer shrink-0"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
              <p className="text-xs font-medium text-[#6d5138] truncate tabular-nums">
                {session
                  ? `${files.length} ${files.length === 1 ? 'file' : 'files'} · ${formatBytes(usedBytes)} · Original Quality`
                  : 'Password-Protected Folder'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {meta && session && (
              <button
                type="button"
                onClick={() => {
                  setShowShareBox((v) => !v);
                  navigator.clipboard?.writeText(shareUrl).catch(() => {});
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 1800);
                }}
                title="Share Permanent Folder Link"
                aria-label="Share folder"
                className="h-9 px-3 rounded-full bg-white/80 hover:bg-white text-[#241407] border border-white/85 inline-flex items-center gap-1.5 text-xs font-bold transition-colors cursor-pointer shadow-2xs"
              >
                <Share2 className="h-4 w-4 text-[#593e28]" />
                <span className="hidden sm:inline">{copiedLink ? 'Copied' : 'Share'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close folder"
              className="h-9 w-9 rounded-full bg-white/75 hover:bg-white text-[#3a2210] border border-white/85 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Shareable Permanent Folder URL Drawer */}
        {meta && session && showShareBox && (
          <div className="rounded-2xl bg-white/82 border border-white/95 p-3.5 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs font-bold text-[#241407]">
              <span>Permanent Folder Link (opens password lock screen)</span>
              <button
                type="button"
                onClick={() => setShowShareBox(false)}
                className="text-[#6d5138] hover:text-[#241407] cursor-pointer"
              >
                Hide
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                onClick={(e) => (e.target as HTMLInputElement).select()}
                className="flex-1 px-3 py-2 rounded-xl bg-[#faf4ea] border border-[#a68d6a]/35 text-xs font-mono text-[#241407] select-all"
              />
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(shareUrl).catch(() => {});
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 1800);
                }}
                className="py-2 px-3.5 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedLink ? 'Copied' : 'Copy Link'}
              </button>
            </div>
          </div>
        )}

        {/* Loading / Unavailable Folder */}
        {isLoadingMeta && !meta && (
          <div className="py-10 text-center flex flex-col items-center gap-1.5">
            <p className="text-xs font-bold text-[#241407]">Loading your folder...</p>
            <p className="text-[11px] font-medium text-[#6d5138]">Fetching folder information</p>
          </div>
        )}

        {metaError && !meta && (
          <div className="rounded-2xl bg-white/85 border border-rose-200 p-6 text-center flex flex-col items-center gap-3">
            <AlertTriangle className="h-8 w-8 text-rose-700" />
            <div>
              <p className="text-sm font-extrabold text-[#241407]">
                {metaError.toLowerCase().includes('not found') ? 'Folder Not Found' : 'Folder Unavailable'}
              </p>
              <p className="text-xs font-medium text-[#6d5138] mt-1">{metaError}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
              <button
                type="button"
                onClick={loadMeta}
                className="py-2 px-4 rounded-xl bg-white border border-[#a68d6a]/35 text-[#241407] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry
              </button>
              {onSearchFolders && (
                <button
                  type="button"
                  onClick={onSearchFolders}
                  className="py-2 px-4 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
                >
                  Search Folders
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="py-2 px-4 rounded-xl bg-white border border-[#a68d6a]/35 text-[#3a2210] text-xs font-bold cursor-pointer"
              >
                Go Home
              </button>
            </div>
          </div>
        )}

        {/* PASSWORD GATE (When Locked) */}
        {!isLoadingMeta && !metaError && meta && !session && (
          <form onSubmit={handleUnlockSubmit} className="flex flex-col gap-3 max-w-[400px] w-full mx-auto py-3">
            <div className="rounded-2xl bg-white/82 border border-white/95 p-4 flex flex-col gap-3">
              <div className="flex items-center gap-2 text-xs font-bold text-[#3a2210]">
                <Lock className="h-4 w-4 text-[#593e28]" />
                <span>Enter folder password to view &amp; manage files</span>
              </div>

              <div className="relative">
                <input
                  type={showSecret ? 'text' : 'password'}
                  required
                  autoFocus
                  value={secretInput}
                  onChange={(e) => setSecretInput(e.target.value)}
                  placeholder="Enter password..."
                  className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-white border border-[#a68d6a]/35 text-sm font-medium text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret((s) => !s)}
                  aria-label={showSecret ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 flex items-center justify-center text-[#6d5138] cursor-pointer"
                >
                  {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>

              {unlockError && (
                <p className="text-xs font-semibold text-rose-700">{unlockError}</p>
              )}

              <button
                type="submit"
                disabled={isUnlocking}
                className="w-full py-2.5 px-5 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm cursor-pointer disabled:opacity-60 transition-colors"
              >
                {isUnlocking ? 'Unlocking...' : 'Open Folder'}
              </button>
            </div>
          </form>
        )}

        {/* UNLOCKED FOLDER VIEW */}
        {meta && session && (
          <div className="flex flex-col gap-3.5">
            {/* Hidden Multi-File Input */}
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) handleUploadFiles(e.target.files);
                e.target.value = '';
              }}
            />

            {/* Action Feedback Banner */}
            {actionBanner && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold border ${
                  actionBanner.type === 'ok'
                    ? 'bg-emerald-50/90 text-emerald-900 border-emerald-200'
                    : 'bg-rose-50/90 text-rose-800 border-rose-200'
                }`}
              >
                {actionBanner.text}
              </div>
            )}

            {/* Active Upload Progress Rows with Retry Button */}
            {uploads.length > 0 && (
              <div className="flex flex-col gap-2">
                {uploads.map((u) => (
                  <div key={u.localId} className="rounded-xl bg-white/85 border border-white/95 px-3 py-2">
                    <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#241407] mb-1">
                      <span className="truncate">{u.name}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        {u.progress.status === 'error' && (
                          <button
                            type="button"
                            onClick={() => handleRetryUpload(u)}
                            className="inline-flex items-center gap-1 py-0.5 px-2 rounded-md bg-amber-100 hover:bg-amber-200 text-amber-950 text-[11px] font-bold cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Retry
                          </button>
                        )}
                        <span className="tabular-nums">{u.progress.percent}%</span>
                      </div>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[#e6d5b7] overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          u.progress.status === 'error'
                            ? 'bg-rose-600'
                            : u.progress.status === 'done'
                            ? 'bg-emerald-700'
                            : 'bg-[#2c1708]'
                        }`}
                        style={{ width: `${u.progress.percent}%` }}
                      />
                    </div>
                    {u.progress.error && (
                      <p className="text-[11px] font-semibold text-rose-700 mt-1">{u.progress.error}</p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Loading Files */}
            {isLoadingFiles ? (
              <div className="py-10 text-center flex flex-col items-center gap-1.5">
                <p className="text-xs font-bold text-[#241407]">Preparing your content...</p>
                <p className="text-[11px] font-medium text-[#6d5138]">Loading protected files</p>
              </div>
            ) : filesError ? (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-4 text-center flex flex-col items-center gap-2">
                <p className="text-xs font-semibold text-rose-700">{filesError}</p>
                <button
                  type="button"
                  onClick={loadFiles}
                  className="inline-flex items-center gap-1 py-1.5 px-3 rounded-lg bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry
                </button>
              </div>
            ) : session.staticOnly && files.length === 0 ? (
              <div className="rounded-2xl bg-white/80 border border-[#a68d6a]/30 py-8 px-5 text-center flex flex-col items-center gap-2.5">
                <div className="h-11 w-11 rounded-2xl bg-emerald-700/10 text-emerald-800 flex items-center justify-center">
                  <FolderLock className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-['Outfit',sans-serif] font-extrabold text-base text-[#241407]">
                    Folder Unlocked Successfully
                  </h3>
                  <p className="text-xs font-medium text-[#6d5138] mt-1 max-w-sm">
                    Password verified on Cloud Vault. This static host does not run the binary file server — open from the live backend URL to upload or download files.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    clearFolderSession(canonicalId);
                    setSession(null);
                    setFiles([]);
                  }}
                  className="py-2 px-4 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer mt-1"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Lock Folder
                </button>
              </div>
            ) : files.length === 0 && !debouncedSearch ? (
              /* EMPTY FOLDER STATE -> Prominent Upload Button */
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (e.dataTransfer.files?.length) handleUploadFiles(e.dataTransfer.files);
                }}
                className={`rounded-2xl border-2 border-dashed py-10 px-5 text-center flex flex-col items-center gap-3 transition-colors ${
                  isDragging ? 'border-[#2c1708] bg-white/90' : 'border-[#a68d6a]/55 bg-white/60'
                }`}
              >
                <div className="h-12 w-12 rounded-2xl bg-[#2c1708]/10 text-[#2c1708] flex items-center justify-center">
                  <Upload className="h-6 w-6" />
                </div>
                <div>
                  <h3 className="font-['Outfit',sans-serif] font-extrabold text-base text-[#241407]">
                    This folder is empty
                  </h3>
                  <p className="text-xs font-medium text-[#6d5138] mt-1 max-w-sm">
                    Drag &amp; drop or upload images, videos, audio, PDFs, or documents in full original quality.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => uploadInputRef.current?.click()}
                  className="py-3 px-6 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm inline-flex items-center gap-2 cursor-pointer transition-colors shadow-sm"
                >
                  <Upload className="h-4 w-4" />
                  Upload Files
                </button>
              </div>
            ) : (
              /* POPULATED FOLDER -> Toolbar + Upload + Auto-Categorized File Groups */
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 flex-1">
                    <div className="relative flex-1 sm:max-w-[240px]">
                      <Search className="h-3.5 w-3.5 text-[#7d644d] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={fileSearch}
                        onChange={(e) => setFileSearch(e.target.value)}
                        placeholder="Search files..."
                        className="w-full pl-8 pr-3 py-2 rounded-xl bg-white/85 border border-white/95 text-xs font-semibold text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => uploadInputRef.current?.click()}
                      className="py-2 px-4 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Upload
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        clearFolderSession(canonicalId);
                        setSession(null);
                        setFiles([]);
                      }}
                      className="py-2 px-3 rounded-xl bg-white/80 border border-white/95 text-xs font-bold text-[#593e28] hover:text-[#241407] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Lock
                    </button>
                  </div>
                </div>

                {/* Automatic Category Filter Tabs (only categories with files appear) */}
                {activeCategoryKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedCategory('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        selectedCategory === 'all'
                          ? 'bg-[#2c1708] text-[#fffaf2]'
                          : 'bg-white/70 text-[#593e28] hover:bg-white'
                      }`}
                    >
                      All ({files.length})
                    </button>
                    {activeCategoryKeys.map((catKey) => {
                      const metaCat = CATEGORY_META[catKey];
                      const CatIcon = metaCat.Icon;
                      return (
                        <button
                          key={catKey}
                          type="button"
                          onClick={() => setSelectedCategory(catKey)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                            selectedCategory === catKey
                              ? 'bg-[#2c1708] text-[#fffaf2]'
                              : 'bg-white/70 text-[#593e28] hover:bg-white'
                          }`}
                        >
                          <CatIcon className="h-3.5 w-3.5" />
                          <span>
                            {metaCat.label} ({categorizedFiles[catKey].length})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {files.length === 0 && debouncedSearch ? (
                  <div className="rounded-2xl bg-white/55 border border-white/80 py-8 px-4 text-center">
                    <FileIcon className="h-6 w-6 text-[#7d644d] mx-auto mb-1.5" />
                    <p className="text-sm font-bold text-[#241407]">No files match "{debouncedSearch}"</p>
                  </div>
                ) : (
                  /* Categorized Sections */
                  <div className="flex flex-col gap-4 max-h-[380px] overflow-y-auto overscroll-contain pr-1">
                    {visibleCategoryKeys.map((catKey) => {
                      const { label, Icon } = CATEGORY_META[catKey];
                      const items = categorizedFiles[catKey];
                      return (
                        <div key={catKey} className="flex flex-col gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-extrabold text-[#3a2210] px-1">
                            <Icon className="h-3.5 w-3.5 text-[#593e28]" />
                            <span>{label}</span>
                            <span className="text-[#7d644d] tabular-nums">· {items.length}</span>
                          </div>

                          {items.map((file) => {
                            const canPreview = isPreviewableMime(file.mimeType);
                            const isBusy = actionBusyId === file.id;

                            return (
                              <div
                                key={file.id}
                                className="rounded-2xl bg-white/82 border border-white/95 p-3 flex flex-col gap-2"
                              >
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <div className="min-w-0 flex-1">
                                    {renamingId === file.id ? (
                                      <div className="flex items-center gap-1.5">
                                        <input
                                          type="text"
                                          value={renameValue}
                                          onChange={(e) => setRenameValue(e.target.value)}
                                          className="flex-1 px-2.5 py-1 rounded-lg bg-white border border-[#593e28] text-xs font-bold text-[#241407]"
                                        />
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => handleRenameSubmit(file.id)}
                                          className="py-1 px-2.5 rounded-lg bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
                                        >
                                          Save
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setRenamingId(null)}
                                          className="py-1 px-2 rounded-lg bg-white text-xs font-bold text-[#593e28] cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <p className="text-sm font-bold text-[#241407] truncate">{file.name}</p>
                                    )}

                                    <p className="text-[11px] font-medium text-[#6d5138] tabular-nums truncate mt-0.5">
                                      {formatBytes(file.sizeBytes)} · {formatShortDate(file.createdAt)}
                                    </p>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                    {canPreview && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleOpenPreview(file)}
                                        className="py-1.5 px-2.5 rounded-xl bg-white hover:bg-[#f7efe1] border border-[#a68d6a]/30 text-xs font-bold text-[#241407] inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <Eye className="h-3.5 w-3.5" />
                                        Preview
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleDownloadFile(file)}
                                      className="py-1.5 px-2.5 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Download className="h-3.5 w-3.5" />
                                      Download
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRenamingId(file.id);
                                        setRenameValue(file.name);
                                      }}
                                      title="Rename file"
                                      aria-label={`Rename ${file.name}`}
                                      className="p-1.5 rounded-xl bg-white hover:bg-[#f7efe1] border border-[#a68d6a]/30 text-[#3a2210] cursor-pointer"
                                    >
                                      <Edit3 className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmTrashId(file.id)}
                                      title="Remove file"
                                      aria-label={`Remove ${file.name}`}
                                      className="p-1.5 rounded-xl bg-white hover:bg-rose-50 border border-[#a68d6a]/30 text-[#593e28] hover:text-rose-700 cursor-pointer"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>

                                {confirmTrashId === file.id && (
                                  <div className="rounded-xl bg-[#f7efe1] border border-[#a68d6a]/35 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                                    <span className="font-semibold text-[#241407]">Remove "{file.name}"?</span>
                                    <div className="flex gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => setConfirmTrashId(null)}
                                        className="py-1 px-2.5 rounded-lg bg-white font-bold text-[#3a2210] cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleMoveToTrash(file.id)}
                                        className="py-1 px-2.5 rounded-lg bg-rose-700 text-white font-bold cursor-pointer"
                                      >
                                        Remove
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {/* Folder Delete Option (Authorized after password unlock on live server) */}
            <div className="flex items-center justify-between pt-2 border-t border-[#a68d6a]/25 text-[11px] font-medium text-[#7d644d]">
              <span>Original lossless quality preserved</span>
              {!session.staticOnly && (
                !showDeleteFolderConfirm ? (
                  <button
                    type="button"
                    onClick={() => setShowDeleteFolderConfirm(true)}
                    className="text-rose-800 hover:underline cursor-pointer font-semibold"
                  >
                    Delete Folder
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowDeleteFolderConfirm(false)}
                      className="text-[#593e28] font-bold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteFolder}
                      className="text-rose-700 font-bold underline cursor-pointer"
                    >
                      Confirm Delete
                    </button>
                  </div>
                )
              )}
            </div>
          </div>
        )}
      </motion.div>

      {/* Inline Secure Preview Lightbox */}
      {previewFile && (
        <div
          onClick={() => setPreviewFile(null)}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/70 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewFile.file.name}`}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="liquid-glass-menu w-full max-w-[820px] max-h-[90vh] rounded-[24px] p-4 sm:p-5 flex flex-col gap-3 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#a68d6a]/25 pb-2.5">
              <div className="min-w-0">
                <p className="font-['Outfit',sans-serif] font-extrabold text-sm text-[#241407] truncate">
                  {previewFile.file.name}
                </p>
                <p className="text-[11px] font-medium text-[#6d5138] tabular-nums">
                  {formatBytes(previewFile.file.sizeBytes)} · {previewFile.file.mimeType}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleDownloadFile(previewFile.file)}
                  className="py-1.5 px-3 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  className="h-8 w-8 rounded-full bg-white/85 flex items-center justify-center text-[#241407] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-[260px] max-h-[72vh] overflow-auto rounded-2xl bg-[#fffaf2] border border-[#a68d6a]/25 flex items-center justify-center p-2">
              {previewFile.file.mimeType.startsWith('image/') && (
                <img
                  src={previewFile.url}
                  alt={previewFile.file.name}
                  className="max-w-full max-h-[66vh] object-contain rounded-lg"
                />
              )}
              {previewFile.file.mimeType.startsWith('video/') && (
                <video
                  src={previewFile.url}
                  controls
                  className="max-w-full max-h-[66vh] rounded-lg"
                />
              )}
              {previewFile.file.mimeType.startsWith('audio/') && (
                <audio src={previewFile.url} controls className="w-full max-w-md" />
              )}
              {previewFile.file.mimeType === 'application/pdf' && (
                <iframe
                  src={previewFile.url}
                  title={previewFile.file.name}
                  className="w-full h-[64vh] rounded-lg border-0"
                />
              )}
              {(previewFile.file.mimeType.startsWith('text/') ||
                previewFile.file.mimeType === 'application/json') && (
                <pre className="w-full h-full max-h-[64vh] overflow-auto text-left text-xs font-mono text-[#241407] p-3 whitespace-pre-wrap break-words">
                  {previewFile.textContent ?? 'Loading text preview...'}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
