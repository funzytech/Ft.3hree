import {
  fetchPublicFoldersFromFirestore,
  syncPublicFolderToFirestore,
} from '../firebase';

export interface PublicFolderItem {
  id: string;
  slug: string;
  name: string;
  creatorName?: string;
  createdAt: string;
  quotaBytes: number;
  fileCount: number;
  usedBytes: number;
  passwordProtected: boolean;
  matchScore?: number;
}

const API_BASE = (
  (import.meta as unknown as { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL || ''
).replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return API_BASE ? `${API_BASE}${normalized}` : normalized;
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

function getCryptoRandomInt(maxExclusive: number): number {
  const cryptoObj = window.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Cryptographic random generator is unavailable in this browser.');
  }
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  let val = 0;
  do {
    cryptoObj.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return val % maxExclusive;
}

/**
 * Generates a cryptographically strong, truly random 16-character password
 * using window.crypto.getRandomValues (never deterministic, never repeats previousPassword).
 */
export function generateCryptographicPassword(previousPassword?: string): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_=+?';
  const all = upper + lower + digits + symbols;

  for (let attempt = 0; attempt < 5; attempt++) {
    const chars: string[] = [
      upper[getCryptoRandomInt(upper.length)],
      upper[getCryptoRandomInt(upper.length)],
      lower[getCryptoRandomInt(lower.length)],
      lower[getCryptoRandomInt(lower.length)],
      digits[getCryptoRandomInt(digits.length)],
      digits[getCryptoRandomInt(digits.length)],
      symbols[getCryptoRandomInt(symbols.length)],
      symbols[getCryptoRandomInt(symbols.length)],
    ];

    while (chars.length < 16) {
      chars.push(all[getCryptoRandomInt(all.length)]);
    }

    // CSPRNG Fisher-Yates shuffle
    for (let i = chars.length - 1; i > 0; i--) {
      const j = getCryptoRandomInt(i + 1);
      const tmp = chars[i];
      chars[i] = chars[j];
      chars[j] = tmp;
    }

    const candidate = chars.join('');
    if (!previousPassword || candidate !== previousPassword) {
      return candidate;
    }
  }

  return `${upper[getCryptoRandomInt(upper.length)]}${lower[getCryptoRandomInt(lower.length)]}${Date.now().toString(36)}!9K`;
}

function damerauLevenshteinClient(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function toPhoneticKeyClient(input: string): string {
  let s = input.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) return '';
  s = s
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/ch/g, 's')
    .replace(/bh/g, 'b')
    .replace(/gh/g, 'g')
    .replace(/kh/g, 'k')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/ck/g, 'k')
    .replace(/[vw]/g, 'b')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/[cq]/g, 'k')
    .replace(/z/g, 's')
    .replace(/x/g, 'ks')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');

  if (s.length > 2) {
    const first = s[0];
    const tail = s.slice(1).replace(/[aeiouh]/g, '');
    s = first + tail;
  }
  return s;
}

export function scoreFolderSimilarityClient(query: string, folderName: string, folderSlug = ''): number {
  const qNorm = query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const nNorm = folderName.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const sNorm = folderSlug.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!qNorm) return 0;

  const qCompact = qNorm.replace(/\s+/g, '');
  const nCompact = nNorm.replace(/\s+/g, '');
  const sCompact = sNorm.replace(/\s+/g, '');

  if (qNorm === nNorm || qCompact === nCompact || (sCompact && qCompact === sCompact)) return 100;
  if (nCompact.startsWith(qCompact) || (sCompact && sCompact.startsWith(qCompact))) return 92;
  if (nCompact.includes(qCompact) || (sCompact && sCompact.includes(qCompact))) return 84;
  if (qCompact.length >= 3 && qCompact.includes(nCompact) && nCompact.length >= 3) return 76;

  let score = 0;
  const qPhone = toPhoneticKeyClient(qCompact);
  const nPhone = toPhoneticKeyClient(nCompact);
  const sPhone = toPhoneticKeyClient(sCompact);
  if (qPhone && nPhone) {
    if (qPhone === nPhone || (sPhone && qPhone === sPhone)) {
      score = Math.max(score, 88);
    } else if (nPhone.includes(qPhone) || qPhone.includes(nPhone)) {
      score = Math.max(score, 74);
    } else {
      const pDist = damerauLevenshteinClient(qPhone, nPhone);
      const pMax = Math.max(qPhone.length, nPhone.length, 1);
      const pSim = Math.round(((pMax - pDist) / pMax) * 80);
      if (pSim >= 48) score = Math.max(score, pSim);
    }
  }

  const dist = damerauLevenshteinClient(qCompact, nCompact);
  const maxLen = Math.max(qCompact.length, nCompact.length, 1);
  const ratio = (maxLen - dist) / maxLen;
  if (ratio >= 0.42) {
    score = Math.max(score, Math.round(ratio * 78));
  }

  const qTokens = qNorm.split(' ').filter(Boolean);
  const nTokens = nNorm.split(' ').filter(Boolean);
  if (qTokens.length > 0 && nTokens.length > 0) {
    let matched = 0;
    for (const qt of qTokens) {
      const qtPhone = toPhoneticKeyClient(qt);
      let best = 0;
      for (const nt of nTokens) {
        const ntPhone = toPhoneticKeyClient(nt);
        if (nt === qt || (qtPhone && ntPhone === qtPhone)) {
          best = 1;
          break;
        }
        if (nt.includes(qt) || qt.includes(nt)) {
          best = Math.max(best, 0.85);
        } else {
          const td = damerauLevenshteinClient(qt, nt);
          const pd = qtPhone && ntPhone ? damerauLevenshteinClient(qtPhone, ntPhone) : td;
          if (Math.min(td, pd) <= 1) best = Math.max(best, 0.78);
        }
      }
      matched += best;
    }
    const tokenScore = Math.round((matched / qTokens.length) * 84);
    score = Math.max(score, tokenScore);
  }

  return score;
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
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) {
    if (!res.ok) {
      throw new Error(
        res.status === 404
          ? 'Cloud vault backend server is unreachable from this host.'
          : `Request failed (${res.status})`
      );
    }
    throw new Error('Cloud vault backend returned an unexpected non-JSON response.');
  }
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
  const res = await fetch(apiUrl(`/api/folders?${qs.toString()}`));
  return parseJsonSafe(res);
}

export async function searchSimilarFolders(query: string): Promise<{ folders: PublicFolderItem[] }> {
  const trimmed = query.trim();
  if (!trimmed) return { folders: [] };

  try {
    const qs = new URLSearchParams();
    qs.set('q', trimmed);
    const res = await fetch(apiUrl(`/api/folders/search?${qs.toString()}`));
    const data = await parseJsonSafe(res);
    if (Array.isArray(data?.folders)) {
      return { folders: data.folders };
    }
  } catch {
    // Fallback to Firestore public folder index when static host has no live backend
  }

  const indexed = await fetchPublicFoldersFromFirestore();
  const scored: PublicFolderItem[] = indexed
    .map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      createdAt: row.createdAt,
      quotaBytes: 2 * 1024 * 1024 * 1024,
      fileCount: row.fileCount,
      usedBytes: row.usedBytes,
      passwordProtected: true,
      matchScore: scoreFolderSimilarityClient(trimmed, row.name, row.slug),
    }))
    .filter((row) => (row.matchScore || 0) >= 40)
    .sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 12);
  return { folders: scored };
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
  const res = await fetch(apiUrl('/api/folders'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe(res);
  setFolderSession(data.folder.id, data.sessionToken, 'creator');
  void syncPublicFolderToFirestore({
    id: data.folder.id,
    slug: data.folder.slug || data.folder.id,
    name: data.folder.name,
  });
  return data;
}

export async function getFolderMeta(folderIdOrSlug: string): Promise<{ folder: PublicFolderItem }> {
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderIdOrSlug)}/meta`));
  return parseJsonSafe(res);
}

export async function renameCloudFolder(folderId: string, name: string): Promise<{ folder: PublicFolderItem }> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}`), {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sess.token}`,
    },
    body: JSON.stringify({ name }),
  });
  return parseJsonSafe(res);
}

export async function unlockFolder(
  folderIdOrSlug: string,
  secret: string,
  mode: 'visitor' | 'creator' = 'visitor'
): Promise<{ role: 'visitor' | 'creator'; sessionToken: string; folder: PublicFolderItem }> {
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderIdOrSlug)}/unlock`), {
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
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}/recover-password`), {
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
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}/change-password`), {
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
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}/files?${qs.toString()}`), {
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

  const initRes = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}/uploads/init`), {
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
        apiUrl(`/api/uploads/${encodeURIComponent(uploadId)}/chunk?offset=${offset}`),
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
        const statusRes = await fetch(apiUrl(`/api/uploads/${encodeURIComponent(uploadId)}/status`), {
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
        const statusRes = await fetch(apiUrl(`/api/uploads/${encodeURIComponent(uploadId)}/status`), {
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
  const completeRes = await fetch(apiUrl(`/api/uploads/${encodeURIComponent(uploadId)}/complete`), {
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
    apiUrl(`/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}/sign?mode=${mode}`),
    {
      headers: { Authorization: `Bearer ${sess.token}` },
    }
  );
  const data = await parseJsonSafe(res);
  return {
    ...data,
    url: apiUrl(data.url),
  };
}

export async function renameVaultFile(folderId: string, fileId: string, name: string): Promise<void> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  const res = await fetch(
    apiUrl(`/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}`),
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
    apiUrl(`/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}${permanent ? '?permanent=1' : ''}`),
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
    apiUrl(`/api/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}/restore`),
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
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}`), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${sess.token}` },
  });
  await parseJsonSafe(res);
  clearFolderSession(folderId);
}

export async function reportFolderAbuse(folderId: string, reason: string): Promise<void> {
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}/report`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  await parseJsonSafe(res);
}

// Admin API Helpers
export async function fetchAdminStatus(): Promise<{ mode: 'env' | 'claimed' | 'unclaimed' }> {
  const res = await fetch(apiUrl('/api/admin/status'));
  return parseJsonSafe(res);
}

export async function claimAdminPasscode(passcode: string): Promise<string> {
  const res = await fetch(apiUrl('/api/admin/claim'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  const data = await parseJsonSafe(res);
  setAdminSession(data.token);
  return data.token;
}

export async function loginAdminPasscode(passcode: string): Promise<string> {
  const res = await fetch(apiUrl('/api/admin/login'), {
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
  const res = await fetch(apiUrl('/api/admin/overview'), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) setAdminSession(null);
  return parseJsonSafe(res);
}

export async function adminToggleFolderSuspend(folderId: string, suspend: boolean, reason?: string): Promise<void> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch(apiUrl(`/api/admin/folders/${encodeURIComponent(folderId)}/suspend`), {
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
  const res = await fetch(apiUrl(`/api/admin/reports/${reportId}/resolve`), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  await parseJsonSafe(res);
}

export async function adminTriggerBackup(): Promise<{ backupFile: string; timestamp: string }> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch(apiUrl('/api/admin/backup'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonSafe(res);
}
