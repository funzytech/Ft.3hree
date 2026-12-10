export interface PublicFolderItem {
  id: string;
  slug: string;
  name: string;
  creatorName: string;
  createdAt: string;
  quotaBytes: number;
  fileCount: number;
  usedBytes: number;
  passwordProtected: boolean;
  matchScore?: number;
}

export interface VaultFileItem {
  id: string;
  folderId: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  checksumShort: string;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOverviewData {
  metrics: {
    totalFolders: number;
    activeFolders: number;
    suspendedFolders: number;
    activeFiles: number;
    trashedFiles: number;
    usedBytes: number;
    lastBackupAt: string | null;
  };
  folders: Array<{
    id: string;
    name: string;
    creatorName: string;
    isSuspended: number;
    suspendReason: string | null;
    deletedAt: string | null;
    createdAt: string;
    fileCount: number;
    usedBytes: number;
  }>;
  abuseReports: Array<{
    id: number;
    folderId: string;
    folderName: string | null;
    reason: string;
    status: string;
    createdAt: string;
  }>;
  uploadFailures: Array<{
    id: number;
    folderId: string | null;
    filename: string | null;
    reason: string;
    sizeBytes: number;
    createdAt: string;
  }>;
  systemErrors: Array<{
    id: number;
    context: string;
    message: string;
    createdAt: string;
  }>;
  auditLogs: Array<{
    id: number;
    folderId: string | null;
    actorRole: string;
    action: string;
    details: string | null;
    createdAt: string;
  }>;
}

export interface UploadProgressInfo {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  status: 'hashing' | 'uploading' | 'verifying' | 'done' | 'error';
  error?: string;
}

// In-memory short-lived session token map (never persisted to localStorage/sessionStorage)
const folderSessions = new Map<string, { token: string; role: 'visitor' | 'creator' }>();
let adminSessionToken: string | null = null;

export function getFolderSession(folderId: string): { token: string; role: 'visitor' | 'creator' } | null {
  return folderSessions.get(folderId) || null;
}

export function setFolderSession(folderId: string, token: string, role: 'visitor' | 'creator'): void {
  folderSessions.set(folderId, { token, role });
}

export function clearFolderSession(folderId: string): void {
  folderSessions.delete(folderId);
}

export function getAdminSession(): string | null {
  return adminSessionToken;
}

export function setAdminSession(token: string | null): void {
  adminSessionToken = token;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function formatShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function checkPasswordStrength(pw: string): {
  score: number;
  label: 'Too weak' | 'Fair' | 'Good' | 'Strong';
  valid: boolean;
} {
  if (!pw || pw.length < 8) {
    return { score: 0, label: 'Too weak', valid: false };
  }
  const checks = [/[a-z]/.test(pw), /[A-Z]/.test(pw), /\d/.test(pw), /[^A-Za-z0-9]/.test(pw)];
  const passed = checks.filter(Boolean).length;
  const bonus = pw.length >= 12 ? 1 : 0;
  const total = Math.min(4, passed + (passed >= 3 ? bonus : 0));
  if (passed < 3) return { score: 1, label: 'Too weak', valid: false };
  if (total === 3) return { score: 3, label: 'Good', valid: true };
  if (total >= 4) return { score: 4, label: 'Strong', valid: true };
  return { score: 2, label: 'Fair', valid: true };
}

/**
 * Deterministically derives a strong password directly from the Folder Name
 * (uppercase, lowercase, '@' symbol, and digits derived from the folder name).
 */
export function generateSecurePassword(folderName = 'ft.3'): string {
  const cleanedTokens = String(folderName || 'ft.3')
    .trim()
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);

  let base = cleanedTokens
    .map((tok) => tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase())
    .join('')
    .slice(0, 14);

  if (!base || !/[a-zA-Z]/.test(base)) {
    base = 'Ft3Vault';
  }
  if (!/[A-Z]/.test(base)) {
    base = base.charAt(0).toUpperCase() + base.slice(1);
  }
  if (!/[a-z]/.test(base)) {
    base = `${base}vault`;
  }

  // Deterministic numeric suffix derived from the folder name characters
  let hash = 5381;
  const src = String(folderName || 'ft.3').toLowerCase();
  for (let i = 0; i < src.length; i++) {
    hash = ((hash << 5) + hash + src.charCodeAt(i)) >>> 0;
  }
  const suffixDigits = String((hash % 8999) + 1000);
  let candidate = `${base}@${suffixDigits}`;
  if (candidate.length < 8) {
    candidate = `${base}@${suffixDigits}${(hash % 90) + 10}`;
  }
  return candidate;
}

async function computeFileSha256Hex(file: File): Promise<string | null> {
  try {
    if (!crypto?.subtle || file.size > 40 * 1024 * 1024) return null;
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

async function parseJsonSafe(res: Response) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function listPublicFolders(params: {
  search?: string;
  sort?: 'newest' | 'oldest';
  page?: number;
  limit?: number;
}): Promise<{ folders: PublicFolderItem[]; total: number; page: number; totalPages: number }> {
  const qs = new URLSearchParams();
  if (params.search) qs.set('search', params.search);
  if (params.sort) qs.set('sort', params.sort);
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  const res = await fetch(`/api/folders?${qs.toString()}`);
  return parseJsonSafe(res);
}

export async function searchSimilarFolders(query: string): Promise<{ folders: PublicFolderItem[] }> {
  const qs = new URLSearchParams();
  qs.set('q', query);
  const res = await fetch(`/api/folders/search?${qs.toString()}`);
  return parseJsonSafe(res);
}

export async function createCloudFolder(input: {
  name: string;
  creatorName?: string;
  password: string;
}): Promise<{
  folder: PublicFolderItem;
  creatorKey: string;
  recoveryKey: string;
  sessionToken: string;
}> {
  const res = await fetch('/api/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe(res);
  setFolderSession(data.folder.id, data.sessionToken, 'creator');
  return data;
}

export async function getFolderMeta(folderIdOrSlug: string): Promise<{ folder: PublicFolderItem }> {
  const res = await fetch(`/api/folders/${encodeURIComponent(folderIdOrSlug)}/meta`);
  return parseJsonSafe(res);
}

export async function unlockFolder(
  folderIdOrSlug: string,
  secret: string,
  mode: 'visitor' | 'creator' = 'visitor'
): Promise<{ role: 'visitor' | 'creator'; sessionToken: string; folder: PublicFolderItem }> {
  const res = await fetch(`/api/folders/${encodeURIComponent(folderIdOrSlug)}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret, mode }),
  });
  const data = await parseJsonSafe(res);
  setFolderSession(data.folder.id, data.sessionToken, data.role);
  return data;
}

export async function recoverFolderPassword(
  folderId: string,
  recoveryKey: string,
  newPassword: string
): Promise<{ role: 'creator'; sessionToken: string }> {
  const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}/recover-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recoveryKey, newPassword }),
  });
  const data = await parseJsonSafe(res);
  setFolderSession(folderId, data.sessionToken, 'creator');
  return data;
}

export async function changeFolderPassword(folderId: string, newPassword: string): Promise<void> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Session expired.');
  const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}/change-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sess.token}`,
    },
    body: JSON.stringify({ newPassword }),
  });
  await parseJsonSafe(res);
}

export async function listFolderFiles(
  folderId: string,
  options: { search?: string; sort?: 'newest' | 'oldest' | 'name' | 'size'; trash?: boolean }
): Promise<{
  role: 'visitor' | 'creator';
  folder: PublicFolderItem;
  files: VaultFileItem[];
}> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const qs = new URLSearchParams();
  if (options.search) qs.set('search', options.search);
  if (options.sort) qs.set('sort', options.sort);
  if (options.trash) qs.set('trash', '1');
  const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}/files?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${sess.token}` },
  });
  if (res.status === 401 || res.status === 403) {
    clearFolderSession(folderId);
  }
  return parseJsonSafe(res);
}

/**
 * Chunked Resumable File Upload with SHA-256 verification and automatic retry/resume.
 */
export async function uploadFileResumable(
  folderId: string,
  file: File,
  onProgress: (info: UploadProgressInfo) => void
): Promise<VaultFileItem> {
  const sess = getFolderSession(folderId);
  if (!sess) {
    throw new Error('Unlock folder with its password to upload files.');
  }

  onProgress({ loadedBytes: 0, totalBytes: file.size, percent: 2, status: 'hashing' });
  const sha256 = await computeFileSha256Hex(file);

  const initRes = await fetch(`/api/folders/${encodeURIComponent(folderId)}/uploads/init`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sess.token}`,
    },
    body: JSON.stringify({
      fileName: file.name,
      sizeBytes: file.size,
      sha256,
    }),
  });
  const initData = await parseJsonSafe(initRes);
  const uploadId: string = initData.uploadId;
  const chunkSize: number = initData.chunkSize || 4 * 1024 * 1024;

  let offset = 0;
  let retries = 0;
  const MAX_RETRIES = 4;

  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    const slice = file.slice(offset, end);

    try {
      const chunkRes = await fetch(
        `/api/uploads/${encodeURIComponent(uploadId)}/chunk?offset=${offset}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/octet-stream',
            Authorization: `Bearer ${sess.token}`,
          },
          body: slice,
        }
      );

      if (chunkRes.status === 409) {
        // Resync byte offset directly from server state
        const statusRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/status`, {
          headers: { Authorization: `Bearer ${sess.token}` },
        });
        const statusData = await parseJsonSafe(statusRes);
        offset = Number(statusData.bytesReceived || 0);
        continue;
      }

      const chunkData = await parseJsonSafe(chunkRes);
      offset = Number(chunkData.bytesReceived);
      retries = 0;

      const pct = Math.min(95, Math.max(5, Math.round((offset / file.size) * 90) + 5));
      onProgress({
        loadedBytes: offset,
        totalBytes: file.size,
        percent: pct,
        status: 'uploading',
      });
    } catch (err) {
      retries++;
      if (retries > MAX_RETRIES) {
        throw err instanceof Error ? err : new Error('Network error during upload.');
      }
      await new Promise((r) => setTimeout(r, 400 * retries));
      // Ask server where the partial upload stopped before resuming
      try {
        const statusRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/status`, {
          headers: { Authorization: `Bearer ${sess.token}` },
        });
        if (statusRes.ok) {
          const st = await statusRes.json();
          if (typeof st.bytesReceived === 'number') {
            offset = st.bytesReceived;
          }
        }
      } catch {}
    }
  }

  onProgress({ loadedBytes: file.size, totalBytes: file.size, percent: 97, status: 'verifying' });
  const completeRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sess.token}` },
  });
  const completeData = await parseJsonSafe(completeRes);
  onProgress({ loadedBytes: file.size, totalBytes: file.size, percent: 100, status: 'done' });
  return completeData.file;
}

export async function signFileAccessUrl(
  folderId: string,
  fileId: string,
  mode: 'download' | 'preview'
): Promise<{ url: string; mimeType: string; name: string; sizeBytes: number }> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const res = await fetch(
    `/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}/sign?mode=${mode}`,
    {
      headers: { Authorization: `Bearer ${sess.token}` },
    }
  );
  return parseJsonSafe(res);
}

export async function renameVaultFile(folderId: string, fileId: string, name: string): Promise<void> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const res = await fetch(
    `/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sess.token}`,
      },
      body: JSON.stringify({ name }),
    }
  );
  await parseJsonSafe(res);
}

export async function deleteVaultFile(folderId: string, fileId: string, permanent = false): Promise<void> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const res = await fetch(
    `/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}${permanent ? '?permanent=1' : ''}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${sess.token}` },
    }
  );
  await parseJsonSafe(res);
}

export async function restoreVaultFile(folderId: string, fileId: string): Promise<void> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const res = await fetch(
    `/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}/restore`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${sess.token}` },
    }
  );
  await parseJsonSafe(res);
}

export async function deleteCloudFolder(folderId: string): Promise<void> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${sess.token}` },
  });
  await parseJsonSafe(res);
  clearFolderSession(folderId);
}

export async function reportFolderAbuse(folderId: string, reason: string): Promise<void> {
  const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  await parseJsonSafe(res);
}

// Admin API Helpers
export async function fetchAdminStatus(): Promise<{ mode: 'env' | 'claimed' | 'unclaimed' }> {
  const res = await fetch('/api/admin/status');
  return parseJsonSafe(res);
}

export async function claimAdminPasscode(passcode: string): Promise<string> {
  const res = await fetch('/api/admin/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  const data = await parseJsonSafe(res);
  setAdminSession(data.token);
  return data.token;
}

export async function loginAdminPasscode(passcode: string): Promise<string> {
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  const data = await parseJsonSafe(res);
  setAdminSession(data.token);
  return data.token;
}

export async function fetchAdminOverview(): Promise<AdminOverviewData> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch('/api/admin/overview', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) setAdminSession(null);
  return parseJsonSafe(res);
}

export async function adminToggleFolderSuspend(folderId: string, suspend: boolean, reason?: string): Promise<void> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch(`/api/admin/folders/${encodeURIComponent(folderId)}/suspend`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ suspend, reason }),
  });
  await parseJsonSafe(res);
}

export async function adminResolveReport(reportId: number): Promise<void> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch(`/api/admin/reports/${reportId}/resolve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  await parseJsonSafe(res);
}

export async function adminTriggerBackup(): Promise<{ backupFile: string; timestamp: string }> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch('/api/admin/backup', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonSafe(res);
}
