import bcrypt from 'bcryptjs';
import { beginGlobalLoad } from '../components/TopProgressBar';
import {
  adminDeletePublicFolderFromFirestore,
  adminSyncFolderSuspendToFirestore,
  adminSyncPublicFolderUpdateToFirestore,
  fetchFolderVaultFromFirestore,
  fetchPublicFolderBySlugOrIdFromFirestore,
  fetchPublicFoldersFromFirestore,
  syncFolderVaultToFirestore,
  syncPublicFolderToFirestore,
} from '../firebase';

async function withGlobalLoad<T>(fn: () => Promise<T>): Promise<T> {
  const done = beginGlobalLoad();
  try {
    return await fn();
  } finally {
    done();
  }
}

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
  staticFallback?: boolean;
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
    slug: string;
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
const folderSessions = new Map<string, { token: string; role: 'visitor' | 'creator'; staticOnly?: boolean; folder?: PublicFolderItem }>();
let adminSessionToken: string | null = null;

export function getFolderSession(folderId: string): { token: string; role: 'visitor' | 'creator'; staticOnly?: boolean } | null {
  const s = folderSessions.get(folderId);
  return s ? { token: s.token, role: s.role, staticOnly: s.staticOnly } : null;
}

export function setFolderSession(
  folderId: string,
  token: string,
  role: 'visitor' | 'creator',
  staticFolder?: PublicFolderItem
): void {
  folderSessions.set(folderId, {
    token,
    role,
    staticOnly: Boolean(staticFolder),
    folder: staticFolder,
  });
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
  if (!pw || pw.length < 6) {
    return { score: 0, label: 'Too weak', valid: false };
  }
  const checks = [/[a-z]/.test(pw), /[A-Z]/.test(pw), /\d/.test(pw), /[^A-Za-z0-9]/.test(pw)];
  const passed = checks.filter(Boolean).length;
  if (passed < 3) return { score: 1, label: 'Too weak', valid: false };
  if (passed >= 4 || (passed >= 3 && pw.length >= 10)) {
    return { score: 4, label: 'Strong', valid: true };
  }
  return { score: 3, label: 'Good', valid: true };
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
 * Generates an unpredictable, non-sequential 2-digit number using CSPRNG
 * avoiding patterns like 12, 23, 34, 11, 22.
 */
function getRandomMemorableDigits(): string {
  const pool = ['27', '38', '47', '48', '52', '58', '63', '69', '73', '74', '82', '84', '92', '95', '29', '37', '49', '57', '64', '79'];
  return pool[getCryptoRandomInt(pool.length)];
}

/**
 * Generates a simple, memorable, one-time readable password directly related
 * to the folder username (e.g. "Shiv@27", "Tech@48", "ShivTech27", "Smart@52")
 * powered by window.crypto.getRandomValues.
 */
export function generateMemorableFolderPassword(
  folderUsername: string,
  previousPassword?: string
): string {
  const words = folderUsername
    .replace(/[^a-zA-Z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => /[a-zA-Z]/.test(w));

  let primaryWord = 'Shiv';
  if (words.length > 0) {
    const letters = words[0].replace(/[^a-zA-Z]/g, '');
    if (letters.length >= 2) {
      primaryWord = letters.charAt(0).toUpperCase() + letters.slice(1, 7).toLowerCase();
    }
  }

  const friendlySuffixWords = ['Tech', 'Smart', 'Box', 'Pro', 'Cloud'];
  const friendlySoloWords = ['Tech', 'Smart', 'Drive', 'Vault'];

  for (let attempt = 0; attempt < 8; attempt++) {
    const digits = getRandomMemorableDigits();
    const pattern = getCryptoRandomInt(4);
    let candidate = '';

    if (pattern === 0) {
      candidate = `${primaryWord}@${digits}`;
    } else if (pattern === 1) {
      const tag = friendlySuffixWords[getCryptoRandomInt(friendlySuffixWords.length)];
      candidate = `${primaryWord}${tag}${digits}`;
    } else if (pattern === 2) {
      const solo = friendlySoloWords[getCryptoRandomInt(friendlySoloWords.length)];
      candidate = `${solo}@${digits}`;
    } else {
      candidate = `${primaryWord}#${digits}`;
    }

    if (checkPasswordStrength(candidate).valid && (!previousPassword || candidate !== previousPassword)) {
      return candidate;
    }
  }

  return `${primaryWord}@${getRandomMemorableDigits()}`;
}

export function generateStyledFolderPassword(
  folderUsername: string,
  _styleIndex = 0,
  previousPassword?: string
): string {
  return generateMemorableFolderPassword(folderUsername, previousPassword);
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
  return withGlobalLoad(async () => {
    const trimmed = query.trim();
    if (!trimmed) return { folders: [] };

    const [apiRes, firestoreRes] = await Promise.allSettled([
      (async () => {
        const qs = new URLSearchParams();
        qs.set('q', trimmed);
        const res = await fetch(apiUrl(`/api/folders/search?${qs.toString()}`));
        const data = await parseJsonSafe(res);
        return Array.isArray(data?.folders) ? (data.folders as PublicFolderItem[]) : [];
      })(),
      fetchPublicFoldersFromFirestore(),
    ]);

    const mergedById = new Map<string, PublicFolderItem>();

    if (apiRes.status === 'fulfilled') {
      for (const item of apiRes.value) {
        mergedById.set(item.id, item);
      }
    }

    if (firestoreRes.status === 'fulfilled') {
      for (const row of firestoreRes.value) {
        if (mergedById.has(row.id)) continue;
        const matchScore = scoreFolderSimilarityClient(trimmed, row.name, row.slug);
        if (matchScore < 40) continue;
        mergedById.set(row.id, {
          id: row.id,
          slug: row.slug,
          name: row.name,
          createdAt: row.createdAt,
          quotaBytes: 100 * 1024 * 1024 * 1024,
          fileCount: row.fileCount,
          usedBytes: row.usedBytes,
          passwordProtected: true,
          matchScore,
        });
      }
    }

    const combined = Array.from(mergedById.values())
      .sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0) || b.createdAt.localeCompare(a.createdAt))
      .slice(0, 16);

    return { folders: combined };
  });
}

function buildLocalSlug(rawName: string): string {
  return (
    rawName
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'Folder'
  );
}

export async function checkFolderUsername(name: string): Promise<{
  available: boolean;
  slug: string;
  suggestedName: string;
  suggestedSlug: string;
}> {
  return withGlobalLoad(async () => {
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 80) {
      throw new Error('Folder username must be 2 to 80 characters.');
    }

    const [apiRes, fbRes] = await Promise.allSettled([
      (async () => {
        const qs = new URLSearchParams();
        qs.set('name', trimmed);
        const res = await fetch(apiUrl(`/api/folders/check-username?${qs.toString()}`));
        return (await parseJsonSafe(res)) as {
          available: boolean;
          slug: string;
          suggestedName: string;
          suggestedSlug: string;
        };
      })(),
      fetchPublicFoldersFromFirestore(),
    ]);

    const indexed = fbRes.status === 'fulfilled' ? fbRes.value : [];
    const isTakenInFirestore = (candName: string, candSlug: string) =>
      indexed.some(
        (f) => f.slug.toLowerCase() === candSlug.toLowerCase() || f.name.toLowerCase() === candName.toLowerCase()
      );

    if (apiRes.status === 'fulfilled') {
      const apiCheck = apiRes.value;
      if (apiCheck.available && !isTakenInFirestore(trimmed, apiCheck.slug)) {
        return apiCheck;
      }
      if (!apiCheck.available && !isTakenInFirestore(apiCheck.suggestedName, apiCheck.suggestedSlug)) {
        return apiCheck;
      }
    }

    const cleanSlug = buildLocalSlug(trimmed);
    const takenByApi = apiRes.status === 'fulfilled' && !apiRes.value.available;
    if (!takenByApi && !isTakenInFirestore(trimmed, cleanSlug)) {
      return { available: true, slug: cleanSlug, suggestedName: trimmed, suggestedSlug: cleanSlug };
    }

    const lastChar = trimmed.slice(-1);
    const repeatChar = /[a-zA-Z0-9]/.test(lastChar) ? lastChar : 'a';
    let candidate = trimmed;
    for (let i = 0; i < 20; i++) {
      candidate = `${candidate}${repeatChar}`.slice(0, 80);
      const candSlug = buildLocalSlug(candidate);
      if (!isTakenInFirestore(candidate, candSlug)) {
        return {
          available: false,
          slug: cleanSlug,
          suggestedName: candidate,
          suggestedSlug: candSlug,
        };
      }
    }

    return {
      available: false,
      slug: cleanSlug,
      suggestedName: `${trimmed}${repeatChar}`,
      suggestedSlug: `${cleanSlug}${repeatChar}`,
    };
  });
}

function generateRandomHexId(): string {
  const bytes = new Uint8Array(6);
  window.crypto.getRandomValues(bytes);
  return 'fld_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createCloudFolder(input: {
  name: string;
  creatorName?: string;
  password: string;
  allowDuplicateSuffix?: boolean;
  idempotencyKey?: string;
}): Promise<{
  folder: PublicFolderItem;
  sessionToken: null;
}> {
  return withGlobalLoad(async () => {
    const cloudPasswordHash = await bcrypt.hash(input.password, 10);
    const quotaBytes = 100 * 1024 * 1024 * 1024;

    try {
      const res = await fetch(apiUrl('/api/folders'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        const data = await parseJsonSafe(res);
        clearFolderSession(data.folder.id);
        await Promise.allSettled([
          syncPublicFolderToFirestore({
            id: data.folder.id,
            slug: data.folder.slug || data.folder.id,
            name: data.folder.name,
          }),
          syncFolderVaultToFirestore({
            id: data.folder.id,
            slug: data.folder.slug || data.folder.id,
            name: data.folder.name,
            passwordHash: cloudPasswordHash,
            quotaBytes: data.folder.quotaBytes || quotaBytes,
          }),
        ]);
        return data;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg &&
        !msg.includes('unreachable') &&
        !msg.includes('non-JSON') &&
        !msg.includes('Failed to fetch') &&
        !msg.includes('Load failed') &&
        !msg.includes('NetworkError')
      ) {
        throw err;
      }
    }

    // Static GitHub Pages fallback (no Express server): persist durably in Firestore
    const check = await checkFolderUsername(input.name);
    let finalName = input.name.trim();
    let finalSlug = check.slug;
    if (!check.available) {
      if (!input.allowDuplicateSuffix) {
        throw new Error('Not Available');
      }
      finalName = check.suggestedName;
      finalSlug = check.suggestedSlug;
    }

    const folderId = generateRandomHexId();
    const nowIso = new Date().toISOString();
    await syncPublicFolderToFirestore({ id: folderId, slug: finalSlug, name: finalName }, true);
    await syncFolderVaultToFirestore(
      { id: folderId, slug: finalSlug, name: finalName, passwordHash: cloudPasswordHash, quotaBytes },
      true
    );

    return {
      folder: {
        id: folderId,
        slug: finalSlug,
        name: finalName,
        createdAt: nowIso,
        quotaBytes,
        fileCount: 0,
        usedBytes: 0,
        passwordProtected: true,
        staticFallback: true,
      },
      sessionToken: null,
    };
  });
}

export async function getFolderMeta(folderIdOrSlug: string): Promise<{ folder: PublicFolderItem }> {
  return withGlobalLoad(async () => {
    try {
      const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderIdOrSlug)}/meta`));
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        if (res.ok) {
          return await parseJsonSafe(res);
        }
        if (res.status === 403) {
          await parseJsonSafe(res);
        }
        // If Express returned 404 (e.g. fresh container), check Firestore below
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('suspended')) {
        throw err;
      }
      // Network/unreachable backend: fall back to Firestore public folder index
    }

    const [fbFolder, vaultDoc] = await Promise.all([
      fetchPublicFolderBySlugOrIdFromFirestore(folderIdOrSlug),
      fetchFolderVaultFromFirestore(folderIdOrSlug).catch(() => null),
    ]);

    if (vaultDoc?.isSuspended) {
      throw new Error('This folder has been suspended by an administrator.');
    }

    const resolved = fbFolder || (vaultDoc ? {
      id: vaultDoc.id,
      slug: vaultDoc.slug,
      name: vaultDoc.name,
      fileCount: 0,
      usedBytes: 0,
      createdAt: vaultDoc.createdAt,
    } : null);

    if (resolved) {
      return {
        folder: {
          id: resolved.id,
          slug: resolved.slug,
          name: resolved.name,
          createdAt: resolved.createdAt,
          quotaBytes: vaultDoc?.quotaBytes || 100 * 1024 * 1024 * 1024,
          fileCount: resolved.fileCount,
          usedBytes: resolved.usedBytes,
          passwordProtected: true,
          staticFallback: true,
        },
      };
    }

    throw new Error('Folder not found.');
  });
}

export async function renameCloudFolder(folderId: string, name: string): Promise<{ folder: PublicFolderItem }> {
  const sess = getFolderSession(folderId);
  if (!sess) throw new Error('Unauthorized');
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}`), {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sess.token}`,
      },
      body: JSON.stringify({ name }),
    });
    return parseJsonSafe(res);
  });
}

export async function unlockFolder(
  folderIdOrSlug: string,
  secret: string,
  mode: 'visitor' | 'creator' = 'visitor'
): Promise<{ role: 'visitor' | 'creator'; sessionToken: string; folder: PublicFolderItem }> {
  return withGlobalLoad(async () => {
    let backendOffline = false;
    let backendNotFound = false;

    try {
      const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderIdOrSlug)}/unlock`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret, mode }),
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        if (res.ok) {
          const data = await parseJsonSafe(res);
          setFolderSession(data.folder.id, data.sessionToken, data.role);
          return data;
        }
        if (res.status === 404) {
          backendNotFound = true;
        } else {
          // 401 wrong password, 403 suspended, 429 rate limited -> surface directly
          await parseJsonSafe(res);
        }
      } else {
        backendOffline = true;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('Incorrect') ||
        msg.includes('suspended') ||
        msg.includes('attempts') ||
        msg.includes('Locked')
      ) {
        throw err;
      }
      backendOffline = true;
    }

    // If live Express server didn't have the folder in SQLite (404), ask Express to restore-unlock directly from Firestore
    if (backendNotFound) {
      const restoreRes = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderIdOrSlug)}/restore-unlock`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret, mode }),
      });
      const restoreData = await parseJsonSafe(restoreRes);
      setFolderSession(restoreData.folder.id, restoreData.sessionToken, restoreData.role);
      return restoreData;
    }

    // Static GitHub Pages fallback (Express unavailable): verify directly against Firestore folder_vaults
    if (backendOffline) {
      const vault = await fetchFolderVaultFromFirestore(folderIdOrSlug);
      if (!vault) {
        throw new Error('Folder lock record is unavailable on this static host.');
      }
      if (vault.isSuspended) {
        throw new Error('This folder is currently suspended.');
      }
      const ok = await bcrypt.compare(secret, vault.passwordHash);
      if (!ok) {
        throw new Error('Incorrect password.');
      }
      const folderObj: PublicFolderItem = {
        id: vault.id,
        slug: vault.slug,
        name: vault.name,
        createdAt: vault.createdAt,
        quotaBytes: vault.quotaBytes,
        fileCount: 0,
        usedBytes: 0,
        passwordProtected: true,
        staticFallback: true,
      };
      const staticToken = `static_cloud_${vault.id}`;
      setFolderSession(vault.id, staticToken, 'visitor', folderObj);
      return {
        role: 'visitor',
        sessionToken: staticToken,
        folder: folderObj,
      };
    }

    throw new Error('Folder unlock failed.');
  });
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
  const sessEntry = folderSessions.get(folderId);
  if (!sessEntry) throw new Error('Unauthorized');
  if (sessEntry.staticOnly && sessEntry.folder) {
    return {
      role: sessEntry.role,
      folder: sessEntry.folder,
      files: [],
    };
  }
  const qs = new URLSearchParams();
  if (options.search) qs.set('search', options.search);
  if (options.sort) qs.set('sort', options.sort);
  if (options.trash) qs.set('trash', '1');
  const res = await fetch(apiUrl(`/api/folders/${encodeURIComponent(folderId)}/files?${qs.toString()}`), {
    headers: { Authorization: `Bearer ${sessEntry.token}` },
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

// Admin API Helpers (Persistent HttpOnly Cookie + In-Memory Short-Lived Bearer Token)
export async function fetchAdminStatus(): Promise<{ mode: 'env' | 'claimed' | 'unclaimed' }> {
  const res = await fetch(apiUrl('/api/admin/status'), { credentials: 'include' });
  return parseJsonSafe(res);
}

export async function restoreAdminSession(): Promise<{
  authenticated: boolean;
  token: string | null;
  method: 'passcode' | 'google' | null;
}> {
  return withGlobalLoad(async () => {
    try {
      const res = await fetch(apiUrl('/api/admin/session'), { credentials: 'include' });
      const data = await parseJsonSafe(res);
      if (data?.authenticated && data?.token) {
        setAdminSession(data.token);
        return { authenticated: true, token: data.token, method: data.method || null };
      }
    } catch {
      // Static host or expired cookie
    }
    return { authenticated: false, token: null, method: null };
  });
}

export async function claimAdminPasscode(passcode: string): Promise<string> {
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl('/api/admin/claim'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    const data = await parseJsonSafe(res);
    setAdminSession(data.token);
    return data.token;
  });
}

export async function loginAdminPasscode(passcode: string): Promise<string> {
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl('/api/admin/login'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    const data = await parseJsonSafe(res);
    setAdminSession(data.token);
    return data.token;
  });
}

export async function loginAdminWithGoogle(idToken: string): Promise<{ token: string; email: string }> {
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl('/api/admin/google-login'), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FT3-Admin',
      },
      body: JSON.stringify({ idToken }),
    });
    const data = await parseJsonSafe(res);
    setAdminSession(data.token);
    return { token: data.token, email: data.email };
  });
}

export async function logoutAdminSession(): Promise<void> {
  setAdminSession(null);
  try {
    await fetch(apiUrl('/api/admin/logout'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'FT3-Admin' },
    });
  } catch {}
}

export async function fetchAdminOverview(): Promise<AdminOverviewData> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl('/api/admin/overview'), {
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) setAdminSession(null);
    return parseJsonSafe(res);
  });
}

export async function adminToggleFolderSuspend(folderId: string, suspend: boolean, reason?: string): Promise<void> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl(`/api/admin/folders/${encodeURIComponent(folderId)}/suspend`), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ suspend, reason }),
    });
    await parseJsonSafe(res);
    void adminSyncFolderSuspendToFirestore(folderId, suspend);
  });
}

export async function adminListFolderFiles(folderId: string): Promise<{
  folder: { id: string; slug: string; name: string; deletedAt: string | null; isSuspended: boolean };
  files: VaultFileItem[];
}> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl(`/api/admin/folders/${encodeURIComponent(folderId)}/files`), {
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    });
    return parseJsonSafe(res);
  });
}

export async function adminSignFileAccessUrl(
  folderId: string,
  fileId: string,
  mode: 'download' | 'preview'
): Promise<{ url: string; mimeType: string; name: string; sizeBytes: number }> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch(
    apiUrl(`/api/admin/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}/sign?mode=${mode}`),
    {
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  const data = await parseJsonSafe(res);
  return {
    ...data,
    url: apiUrl(data.url),
  };
}

export async function adminDeleteVaultFile(folderId: string, fileId: string): Promise<void> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch(
    apiUrl(`/api/admin/folders/${encodeURIComponent(folderId)}/files/${encodeURIComponent(fileId)}`),
    {
      method: 'DELETE',
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  await parseJsonSafe(res);
}

export async function adminUpdateFolder(
  folderId: string,
  input: { name?: string; slug?: string; newPassword?: string; resetPasswordAuthorized?: boolean }
): Promise<{ folder: { id: string; name: string; slug: string } }> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl(`/api/admin/folders/${encodeURIComponent(folderId)}`), {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input),
    });
    const data = await parseJsonSafe(res);
    if (data?.folder) {
      const passwordHash =
        input.resetPasswordAuthorized && input.newPassword
          ? await bcrypt.hash(input.newPassword, 10)
          : undefined;
      void adminSyncPublicFolderUpdateToFirestore({
        ...data.folder,
        passwordHash,
      });
    }
    return data;
  });
}

export async function adminDeleteFolder(folderId: string): Promise<void> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl(`/api/admin/folders/${encodeURIComponent(folderId)}`), {
      method: 'DELETE',
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    });
    await parseJsonSafe(res);
    void adminDeletePublicFolderFromFirestore(folderId);
  });
}

export async function adminResolveReport(reportId: number): Promise<void> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  const res = await fetch(apiUrl(`/api/admin/reports/${reportId}/resolve`), {
    method: 'POST',
    credentials: 'include',
    headers: { Authorization: `Bearer ${token}` },
  });
  await parseJsonSafe(res);
}

export async function adminTriggerBackup(): Promise<{ backupFile: string; timestamp: string }> {
  const token = getAdminSession();
  if (!token) throw new Error('Admin login required.');
  return withGlobalLoad(async () => {
    const res = await fetch(apiUrl('/api/admin/backup'), {
      method: 'POST',
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    });
    return parseJsonSafe(res);
  });
}
