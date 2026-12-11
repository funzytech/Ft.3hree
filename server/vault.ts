import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import bcrypt from 'bcryptjs';

// ============================================================================
// Private Paths & Confined Storage Directories (never exposed via express.static)
// ============================================================================
const ROOT_DIR = process.cwd();
const DATA_DIR = path.resolve(ROOT_DIR, 'data');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const STORAGE_ROOT = path.resolve(ROOT_DIR, 'storage');
const VAULT_DIR = path.resolve(STORAGE_ROOT, 'vault');
const STAGING_DIR = path.resolve(STORAGE_ROOT, 'staging');
const DB_PATH = path.resolve(DATA_DIR, 'vault.db');

for (const dir of [DATA_DIR, BACKUP_DIR, STORAGE_ROOT, VAULT_DIR, STAGING_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB per file
export const FOLDER_QUOTA_BYTES = 100 * 1024 * 1024 * 1024; // 100 GB per folder
export const CHUNK_MAX_BYTES = 8 * 1024 * 1024; // 8 MB max chunk
export const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const DOWNLOAD_SIG_TTL_MS = 90 * 1000; // 90 seconds
export const RATE_LIMIT_MAX_ATTEMPTS = 5;
export const RATE_LIMIT_LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes
const BCRYPT_ROUNDS = 10;

// Runtime secret read from env with strong ephemeral fallback (never logged or returned)
const TOKEN_SECRET: Buffer = process.env.VAULT_TOKEN_SECRET
  ? crypto.createHash('sha256').update(process.env.VAULT_TOKEN_SECRET).digest()
  : crypto.randomBytes(32);

// ============================================================================
// SQLite ACID Database Initialization & Schema
// ============================================================================
export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    slug TEXT,
    name TEXT NOT NULL,
    creator_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    creator_key_hash TEXT NOT NULL,
    recovery_key_hash TEXT NOT NULL,
    quota_bytes INTEGER NOT NULL DEFAULT 107374182400,
    is_suspended INTEGER NOT NULL DEFAULT 0,
    suspend_reason TEXT,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL,
    safe_name TEXT NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    size_bytes INTEGER NOT NULL,
    detected_mime TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    deleted_at TEXT,
    deleted_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_files_folder_active ON files(folder_id, deleted_at);

  CREATE TABLE IF NOT EXISTS upload_sessions (
    id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL,
    safe_name TEXT NOT NULL,
    expected_size INTEGER NOT NULL,
    expected_sha256 TEXT,
    bytes_received INTEGER NOT NULL DEFAULT 0,
    staging_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'in_progress',
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id TEXT,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT,
    ip_hash TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS upload_failures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id TEXT,
    filename TEXT,
    reason TEXT NOT NULL,
    size_bytes INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS abuse_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS system_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    context TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    passcode_hash TEXT NOT NULL,
    claimed_at TEXT NOT NULL
  );
`);

// Safe migration: ensure folders.slug, idempotency_key, and password_locked_at exist for existing databases
try {
  const cols = db.prepare('PRAGMA table_info(folders)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'slug')) {
    db.exec('ALTER TABLE folders ADD COLUMN slug TEXT');
  }
  if (!cols.some((c) => c.name === 'idempotency_key')) {
    db.exec('ALTER TABLE folders ADD COLUMN idempotency_key TEXT');
  }
  if (!cols.some((c) => c.name === 'password_locked_at')) {
    db.exec('ALTER TABLE folders ADD COLUMN password_locked_at TEXT');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_slug ON folders(slug) WHERE slug IS NOT NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_idempotency ON folders(idempotency_key) WHERE idempotency_key IS NOT NULL');
} catch {
  // Ignore if already migrated
}

export const RESERVED_ROUTE_SLUGS = new Set([
  'new-folder',
  'view-folder',
  'pay',
  'donate',
  'admin',
  'api',
  'assets',
  'ft-3',
  'vault',
  'folder',
  'thanks',
  'index',
  '404',
]);

export function slugifyFolderName(rawName: string): string {
  const cleaned = String(rawName || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || 'Folder';
}

export function isFolderSlugAvailable(rawName: string, excludeFolderId?: string): {
  available: boolean;
  slug: string;
  isReserved: boolean;
} {
  const trimmed = String(rawName || '').trim();
  const slug = slugifyFolderName(trimmed);
  const isReserved = RESERVED_ROUTE_SLUGS.has(slug.toLowerCase());
  if (isReserved) {
    return { available: false, slug, isReserved: true };
  }

  const existing = excludeFolderId
    ? (db
        .prepare(
          `SELECT id FROM folders
           WHERE id != ?
             AND (LOWER(slug) = LOWER(?) OR LOWER(name) = LOWER(?))`
        )
        .get(excludeFolderId, slug, trimmed) as { id: string } | undefined)
    : (db
        .prepare(
          `SELECT id FROM folders
           WHERE LOWER(slug) = LOWER(?) OR LOWER(name) = LOWER(?)`
        )
        .get(slug, trimmed) as { id: string } | undefined);

  return {
    available: !existing,
    slug,
    isReserved: false,
  };
}

export function suggestDuplicateLastCharFolderName(rawName: string): {
  name: string;
  slug: string;
} {
  const baseName = String(rawName || '').trim().slice(0, 60) || 'Folder';
  const baseSlug = slugifyFolderName(baseName);
  const lastNameChar = baseName.slice(-1);
  const repeatChar = /[a-zA-Z0-9]/.test(lastNameChar) ? lastNameChar : baseSlug.slice(-1) || 'a';

  let candidateName = baseName;
  let guard = 0;
  while (guard < 25) {
    candidateName = `${candidateName}${repeatChar}`.slice(0, 80);
    const check = isFolderSlugAvailable(candidateName);
    if (check.available) {
      return { name: candidateName, slug: check.slug };
    }
    guard++;
  }

  let num = 2;
  while (num < 9999) {
    const fallbackName = `${baseName.slice(0, 74)}${num}`;
    const check = isFolderSlugAvailable(fallbackName);
    if (check.available) {
      return { name: fallbackName, slug: check.slug };
    }
    num++;
  }

  const tsName = `${baseName.slice(0, 68)}${Date.now().toString(36).slice(-4)}`;
  return { name: tsName, slug: slugifyFolderName(tsName) };
}

export function generateUniqueFolderSlug(name: string): string {
  const initial = isFolderSlugAvailable(name);
  if (initial.available) {
    return initial.slug;
  }
  return suggestDuplicateLastCharFolderName(name).slug;
}

/**
 * Optimal String Alignment / Damerau-Levenshtein distance:
 * handles missing chars, extra chars, substitutions, and adjacent transpositions.
 */
function damerauLevenshteinDistance(a: string, b: string): number {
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

function bigramDiceSimilarity(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) {
    return a === b ? 1 : a.includes(b) || b.includes(a) ? 0.5 : 0;
  }
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) || 0;
    if (count > 0) {
      matches++;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * matches) / (a.length - 1 + (b.length - 1));
}

/**
 * Phonetic key normalizer supporting both English & South Asian/Hindi transliterations
 * (e.g. SHIB <-> SHIV <-> SIB <-> CIB, KUMR <-> KUMAR, PH <-> F).
 */
export function toPhoneticKey(raw: string): string {
  let s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/ch/g, 'c')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/bh/g, 'b')
    .replace(/gh/g, 'g')
    .replace(/kh/g, 'k')
    .replace(/[vw]/g, 'b')
    .replace(/[cq]/g, 'k')
    .replace(/ce/g, 'se')
    .replace(/ci/g, 'si')
    .replace(/cy/g, 'sy')
    .replace(/^c/g, 's')
    .replace(/z/g, 's')
    .replace(/j/g, 'g')
    .replace(/(.)\1+/g, '$1');

  // Keep leading char, normalize vowel clusters while preserving skeleton
  if (s.length <= 2) return s;
  const head = s[0];
  const tail = s
    .slice(1)
    .replace(/[aeiouy]+/g, 'a')
    .replace(/a$/g, '');
  return (head + tail).replace(/a/g, '');
}

/**
 * Multi-signal fuzzy + phonetic similarity score (0..100).
 * Tolerates case, spacing ("SHIBKUMAR"), typos ("KUMR"), and phonetic variants ("SHIV", "SIB", "CIB").
 */
export function scoreFolderSimilarity(query: string, folderName: string, folderSlug?: string | null): number {
  const qNorm = query.trim().replace(/\s+/g, ' ').toLowerCase();
  const nNorm = folderName.trim().replace(/\s+/g, ' ').toLowerCase();
  const sNorm = (folderSlug || '').trim().toLowerCase();
  if (!qNorm || !nNorm) return 0;

  const qAlpha = qNorm.replace(/[^a-z0-9]/g, '');
  const nAlpha = nNorm.replace(/[^a-z0-9]/g, '');
  const sAlpha = sNorm.replace(/[^a-z0-9]/g, '');

  if (qNorm === nNorm || (sNorm && qNorm === sNorm)) return 100;
  if (qAlpha && qAlpha === nAlpha) return 98;
  if (nNorm.startsWith(qNorm) || (sNorm && sNorm.startsWith(qNorm)) || (qAlpha && nAlpha.startsWith(qAlpha))) return 92;
  if (nNorm.includes(qNorm) || (sNorm && sNorm.includes(qNorm)) || (qAlpha && qAlpha.length >= 2 && nAlpha.includes(qAlpha))) return 86;
  if (qNorm.includes(nNorm) && nNorm.length >= 2) return 78;

  // Phonetic whole-string similarity
  const qPhon = toPhoneticKey(qAlpha || qNorm);
  const nPhon = toPhoneticKey(nAlpha || nNorm);
  let phoneticFullScore = 0;
  if (qPhon && nPhon) {
    if (qPhon === nPhon) {
      phoneticFullScore = 94;
    } else {
      const pDist = damerauLevenshteinDistance(qPhon, nPhon);
      const pMax = Math.max(qPhon.length, nPhon.length);
      const pSim = pMax > 0 ? 1 - pDist / pMax : 0;
      if (pSim >= 0.55) {
        phoneticFullScore = Math.round(pSim * 88);
      }
    }
  }

  // Per-token fuzzy + phonetic scoring
  const qTokens = qNorm.split(/[\s._-]+/).filter(Boolean);
  const nTokens = nNorm.split(/[\s._-]+/).filter(Boolean);
  let tokenSum = 0;
  let tokenBest = 0;
  for (const qt of qTokens) {
    const qtPhon = toPhoneticKey(qt);
    let bestForQt = 0;
    for (const nt of nTokens) {
      const ntPhon = toPhoneticKey(nt);
      if (qt === nt) bestForQt = Math.max(bestForQt, 95);
      else if (qtPhon && ntPhon && qtPhon === ntPhon) bestForQt = Math.max(bestForQt, 88);
      else if (nt.startsWith(qt) || nt.includes(qt)) bestForQt = Math.max(bestForQt, 78);
      else {
        const dist = damerauLevenshteinDistance(qt, nt);
        const maxLen = Math.max(qt.length, nt.length);
        const sim = maxLen > 0 ? 1 - dist / maxLen : 0;
        const pDist = qtPhon && ntPhon ? damerauLevenshteinDistance(qtPhon, ntPhon) : 99;
        const pMax = Math.max(qtPhon.length, ntPhon.length);
        const pSim = pMax > 0 ? 1 - pDist / pMax : 0;
        const comb = Math.max(sim, pSim * 0.96);
        if (comb >= 0.45) bestForQt = Math.max(bestForQt, Math.round(comb * 82));
      }
    }
    tokenSum += bestForQt;
    tokenBest = Math.max(tokenBest, bestForQt);
  }
  const tokenAvgScore = qTokens.length > 0 ? Math.round(tokenSum / qTokens.length) : 0;

  const fullDist = damerauLevenshteinDistance(qAlpha || qNorm, nAlpha || nNorm);
  const fullMax = Math.max((qAlpha || qNorm).length, (nAlpha || nNorm).length);
  const editScore = fullMax > 0 ? Math.round((1 - fullDist / fullMax) * 84) : 0;
  const diceScore = Math.round(bigramDiceSimilarity(qAlpha || qNorm, nAlpha || nNorm) * 80);
  const slugDice = sAlpha ? Math.round(bigramDiceSimilarity(qAlpha || qNorm, sAlpha) * 76) : 0;

  return Math.max(
    phoneticFullScore,
    tokenAvgScore,
    Math.round(tokenBest * 0.85),
    editScore,
    diceScore,
    slugDice
  );
}

// Safe path confinement helper
export function resolveConfinedPath(baseDir: string, childKey: string): string {
  if (!/^[a-zA-Z0-9_.\-]+$/.test(childKey) || childKey.includes('..')) {
    throw new Error('Invalid storage key');
  }
  const resolved = path.resolve(baseDir, childKey);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(String(rawName || 'file').replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_')).trim();
  const collapsed = base.replace(/\s+/g, ' ').slice(0, 140);
  if (!collapsed || collapsed === '.' || collapsed === '..') {
    return `file_${Date.now()}`;
  }
  return collapsed;
}

export function hashIp(ip: string | undefined): string {
  return crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(String(ip || 'unknown'))
    .digest('hex')
    .slice(0, 16);
}

export function logAudit(folderId: string | null, actorRole: string, action: string, details: string, ip?: string): void {
  try {
    db.prepare(
      'INSERT INTO audit_logs (folder_id, actor_role, action, details, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(folderId, actorRole, action, details.slice(0, 500), hashIp(ip), new Date().toISOString());
  } catch {
    // Non-fatal logging failure
  }
}

export function logSystemError(context: string, err: unknown): void {
  try {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare('INSERT INTO system_errors (context, message, created_at) VALUES (?, ?, ?)').run(
      context.slice(0, 80),
      msg.slice(0, 400),
      new Date().toISOString()
    );
  } catch {
    // Non-fatal
  }
}

export function logUploadFailure(folderId: string | null, filename: string, reason: string, sizeBytes = 0): void {
  try {
    db.prepare(
      'INSERT INTO upload_failures (folder_id, filename, reason, size_bytes, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(folderId, filename.slice(0, 140), reason.slice(0, 300), sizeBytes, new Date().toISOString());
  } catch {
    // Non-fatal
  }
}

// ============================================================================
// Automated Rolling Backup & Stale Staging Cleanup
// ============================================================================
let lastBackupAt: string | null = null;

export async function runVaultBackup(): Promise<{ backupFile: string; timestamp: string }> {
  const backupFile = path.resolve(BACKUP_DIR, 'vault-latest.db');
  await sqliteBackup(db, backupFile);
  lastBackupAt = new Date().toISOString();
  return { backupFile: 'data/backups/vault-latest.db', timestamp: lastBackupAt };
}

export function getLastBackupTimestamp(): string | null {
  if (lastBackupAt) return lastBackupAt;
  const backupFile = path.resolve(BACKUP_DIR, 'vault-latest.db');
  if (fs.existsSync(backupFile)) {
    return fs.statSync(backupFile).mtime.toISOString();
  }
  return null;
}

// Clean up ONLY verified incomplete stale upload sessions (> 24 hours old) — NEVER touches committed files!
export function cleanupStaleIncompleteUploads(): number {
  const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const staleRows = db
    .prepare("SELECT id, staging_key FROM upload_sessions WHERE status = 'in_progress' AND updated_at < ?")
    .all(cutoffIso) as Array<{ id: string; staging_key: string }>;

  let cleaned = 0;
  for (const row of staleRows) {
    try {
      const partPath = resolveConfinedPath(STAGING_DIR, row.staging_key);
      if (fs.existsSync(partPath)) {
        fs.unlinkSync(partPath);
      }
      db.prepare("UPDATE upload_sessions SET status = 'expired', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        row.id
      );
      cleaned++;
    } catch {
      // Ignore individual cleanup failure
    }
  }
  return cleaned;
}

// Trigger startup backup and hourly maintenance
runVaultBackup().catch((err) => logSystemError('startup_backup', err));
const maintenanceTimer = setInterval(() => {
  cleanupStaleIncompleteUploads();
  runVaultBackup().catch((err) => logSystemError('scheduled_backup', err));
}, 60 * 60 * 1000);
maintenanceTimer.unref?.();

// ============================================================================
// Server-Side Password Hashing (scrypt + per-password random salt) & Tokens
// ============================================================================
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export async function hashSecret(plain: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      plain,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, key) => (err ? reject(err) : resolve(key))
    );
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export async function verifySecret(plain: string, storedHash: string): Promise<boolean> {
  if (!plain || !storedHash) return false;
  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 6) return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || expected.length === 0) {
      return false;
    }
    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(plain, salt, expected.length, { N: n, r, p }, (err, key) =>
        err ? reject(err) : resolve(key)
      );
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }
  // Backward compatibility with legacy bcrypt hashes
  return bcrypt.compare(plain, storedHash);
}

export function evaluatePasswordStrength(pw: string): { valid: boolean; reason?: string } {
  if (typeof pw !== 'string' || pw.length < 6 || pw.length > 128) {
    return { valid: false, reason: 'Password must be between 6 and 128 characters.' };
  }
  const hasLower = /[a-z]/.test(pw);
  const hasUpper = /[A-Z]/.test(pw);
  const hasDigit = /\d/.test(pw);
  const hasSymbol = /[^A-Za-z0-9]/.test(pw);
  const score = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (score < 3) {
    return { valid: false, reason: 'Include letters (uppercase & lowercase) with numbers or @ symbol (e.g. Shiv@27).' };
  }
  return { valid: true };
}

export function evaluateAdminPasscodeStrength(pw: string): { valid: boolean; reason?: string } {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128) {
    return { valid: false, reason: 'Admin passcode must be between 8 and 128 characters.' };
  }
  const hasLower = /[a-z]/.test(pw);
  const hasUpper = /[A-Z]/.test(pw);
  const hasDigit = /\d/.test(pw);
  const hasSymbol = /[^A-Za-z0-9]/.test(pw);
  const score = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (score < 3) {
    return { valid: false, reason: 'Admin passcode needs at least 3 of: uppercase, lowercase, number, and symbol.' };
  }
  return { valid: true };
}

export interface FolderSessionPayload {
  folderId: string;
  role: 'visitor' | 'creator';
  exp: number;
  nonce: string;
}

export interface AdminSessionPayload {
  role: 'admin';
  exp: number;
  nonce: string;
}

function signPayload(payloadObj: object): string {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySignedToken<T extends { exp: number }>(token: string): T | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(payloadB64).digest('base64url');
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as T;
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function issueFolderSession(folderId: string, role: 'visitor' | 'creator'): string {
  const payload: FolderSessionPayload = {
    folderId,
    role,
    exp: Date.now() + SESSION_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  return signPayload(payload);
}

export function verifyFolderSession(authHeader: string | undefined, folderId: string): FolderSessionPayload | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const payload = verifySignedToken<FolderSessionPayload>(token);
  if (!payload || payload.folderId !== folderId) return null;
  if (payload.role !== 'visitor' && payload.role !== 'creator') return null;
  return payload;
}

const ADMIN_PERSISTENT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days persistent admin session

export function issueAdminSession(method: 'passcode' | 'google' = 'passcode'): string {
  const payload: AdminSessionPayload & { method?: string } = {
    role: 'admin',
    method,
    exp: Date.now() + SESSION_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  return signPayload(payload);
}

export function issuePersistentAdminCookieToken(method: 'passcode' | 'google' = 'passcode'): string {
  const payload = {
    role: 'admin',
    method,
    exp: Date.now() + ADMIN_PERSISTENT_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  return signPayload(payload);
}

export function verifyPersistentAdminCookieToken(token: string | undefined): { valid: boolean; method: 'passcode' | 'google' } {
  if (!token) return { valid: false, method: 'passcode' };
  const payload = verifySignedToken<AdminSessionPayload & { method?: string }>(token);
  if (!payload || payload.role !== 'admin') {
    return { valid: false, method: 'passcode' };
  }
  return { valid: true, method: payload.method === 'google' ? 'google' : 'passcode' };
}

export function verifyAdminSession(authHeader: string | undefined): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7).trim();
  const payload = verifySignedToken<AdminSessionPayload>(token);
  return Boolean(payload && payload.role === 'admin');
}

const ADMIN_GOOGLE_EMAIL = 'funzytechx@gmail.com';
let cachedCerts: Record<string, string> = {};
let cachedCertsExpiresAt = 0;

function getFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(ROOT_DIR, 'firebase-applet-config.json');
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
      return parsed.projectId.trim();
    }
  } catch {}
  return process.env.FIREBASE_PROJECT_ID || 'gen-lang-client-0113225813';
}

async function fetchFirebasePublicCerts(): Promise<Record<string, string>> {
  if (Object.keys(cachedCerts).length > 0 && Date.now() < cachedCertsExpiresAt) {
    return cachedCerts;
  }
  const resp = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  if (!resp.ok) {
    throw new Error('Unable to fetch Firebase public verification certificates.');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, parseInt(maxAgeMatch[1], 10)) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  cachedCertsExpiresAt = Date.now() + maxAgeSec * 1000;
  return cachedCerts;
}

export async function verifyFirebaseAdminIdToken(idToken: string): Promise<{ valid: boolean; email?: string; error?: string }> {
  if (typeof idToken !== 'string' || !idToken.trim()) {
    return { valid: false, error: 'Missing Firebase ID token.' };
  }
  const segments = idToken.trim().split('.');
  if (segments.length !== 3) {
    return { valid: false, error: 'Malformed ID token.' };
  }

  const [headerB64, payloadB64, sigB64] = segments;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, error: 'Invalid token encoding.' };
  }

  if (header.alg !== 'RS256' || !header.kid) {
    return { valid: false, error: 'Unsupported token signature algorithm.' };
  }

  let certs = await fetchFirebasePublicCerts();
  let cert = certs[header.kid];
  if (!cert) {
    cachedCertsExpiresAt = 0;
    certs = await fetchFirebasePublicCerts();
    cert = certs[header.kid];
  }
  if (!cert) {
    return { valid: false, error: 'Signing key not found.' };
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const isSigValid = verifier.verify(cert, Buffer.from(sigB64, 'base64url'));
  if (!isSigValid) {
    return { valid: false, error: 'Invalid Firebase ID token signature.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const projectId = getFirebaseProjectId();
  if (payload.aud !== projectId) {
    return { valid: false, error: 'Token audience mismatch.' };
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    return { valid: false, error: 'Token issuer mismatch.' };
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    return { valid: false, error: 'Token subject missing.' };
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return { valid: false, error: 'Firebase session expired.' };
  }
  const email = (payload.email || '').toLowerCase().trim();
  if (payload.email_verified !== true || email !== ADMIN_GOOGLE_EMAIL) {
    return { valid: false, error: `Only verified admin Google account (${ADMIN_GOOGLE_EMAIL}) is authorized.` };
  }
  return { valid: true, email };
}

export type SignedStreamMode = 'download' | 'preview' | 'admin_download' | 'admin_preview';

export function signDownloadUrlToken(fileId: string, folderId: string, mode: SignedStreamMode): {
  exp: number;
  sig: string;
} {
  const exp = Date.now() + DOWNLOAD_SIG_TTL_MS;
  const msg = `${fileId}:${folderId}:${mode}:${exp}`;
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(msg).digest('base64url');
  return { exp, sig };
}

export function verifyDownloadUrlToken(
  fileId: string,
  folderId: string,
  mode: SignedStreamMode,
  expStr: string,
  sigStr: string
): boolean {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  if (!sigStr) return false;
  const msg = `${fileId}:${folderId}:${mode}:${exp}`;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(msg).digest('base64url');
  const a = Buffer.from(sigStr);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ============================================================================
// Brute-Force Rate Limiting
// ============================================================================
export function checkRateLimit(bucketKey: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const row = db
    .prepare('SELECT attempts, locked_until FROM rate_limits WHERE bucket_key = ?')
    .get(bucketKey) as { attempts: number; locked_until: number } | undefined;

  if (!row) return { allowed: true, retryAfterSec: 0 };
  if (row.locked_until > now) {
    return { allowed: false, retryAfterSec: Math.ceil((row.locked_until - now) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordFailedAttempt(bucketKey: string): { locked: boolean; retryAfterSec: number; remaining: number } {
  const now = Date.now();
  const row = db
    .prepare('SELECT attempts, locked_until FROM rate_limits WHERE bucket_key = ?')
    .get(bucketKey) as { attempts: number; locked_until: number } | undefined;

  let attempts = row && row.locked_until <= now ? row.attempts + 1 : 1;
  let lockedUntil = 0;
  if (attempts >= RATE_LIMIT_MAX_ATTEMPTS) {
    lockedUntil = now + RATE_LIMIT_LOCKOUT_MS;
    attempts = 0;
  }

  db.prepare(
    `INSERT INTO rate_limits (bucket_key, attempts, locked_until, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(bucket_key) DO UPDATE SET attempts = excluded.attempts, locked_until = excluded.locked_until, updated_at = excluded.updated_at`
  ).run(bucketKey, attempts, lockedUntil, now);

  return {
    locked: lockedUntil > 0,
    retryAfterSec: lockedUntil > 0 ? Math.ceil(RATE_LIMIT_LOCKOUT_MS / 1000) : 0,
    remaining: lockedUntil > 0 ? 0 : RATE_LIMIT_MAX_ATTEMPTS - attempts,
  };
}

export function clearRateLimit(bucketKey: string): void {
  db.prepare('DELETE FROM rate_limits WHERE bucket_key = ?').run(bucketKey);
}

// ============================================================================
// Server-Side File Content Magic-Byte & Malware Heuristic Inspection
// ============================================================================
const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.msi', '.ps1', '.vbs', '.js', '.mjs', '.cjs',
  '.sh', '.bash', '.php', '.py', '.rb', '.pl', '.jar', '.apk', '.ipa', '.app',
  '.scr', '.pif', '.com', '.hta', '.html', '.htm', '.svg',
]);

export interface FileInspectionResult {
  safe: boolean;
  detectedMime: string;
  reason?: string;
}

export function inspectUploadedFileContent(filePath: string, safeName: string): FileInspectionResult {
  const ext = path.extname(safeName).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    return { safe: false, detectedMime: 'application/x-blocked', reason: `File extension ${ext} is blocked for security.` };
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size === 0) {
      return { safe: false, detectedMime: 'application/octet-stream', reason: 'Empty files are not allowed.' };
    }
    if (stat.size > MAX_FILE_SIZE_BYTES) {
      return { safe: false, detectedMime: 'application/octet-stream', reason: 'File exceeds the 2 GB size limit.' };
    }

    const sampleSize = Math.min(stat.size, 8192);
    const buf = Buffer.alloc(sampleSize);
    fs.readSync(fd, buf, 0, sampleSize, 0);

    // Block native executables (PE/MZ, ELF, Mach-O, Shebang scripts)
    if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) {
      return { safe: false, detectedMime: 'application/x-dosexec', reason: 'Executable binary (PE/MZ) detected and blocked.' };
    }
    if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
      return { safe: false, detectedMime: 'application/x-elf', reason: 'Executable binary (ELF) detected and blocked.' };
    }
    if (
      buf.length >= 4 &&
      ((buf[0] === 0xcf && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe) ||
        (buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && buf[3] === 0xcf) ||
        (buf[0] === 0xca && buf[1] === 0xfe && buf[2] === 0xba && buf[3] === 0xbe))
    ) {
      return { safe: false, detectedMime: 'application/x-mach-binary', reason: 'Executable binary detected and blocked.' };
    }
    if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) {
      return { safe: false, detectedMime: 'text/x-shellscript', reason: 'Shell script header detected and blocked.' };
    }

    // JPEG: FF D8 FF
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return { safe: true, detectedMime: 'image/jpeg' };
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
    ) {
      return { safe: true, detectedMime: 'image/png' };
    }
    // GIF: GIF87a / GIF89a
    if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a') {
      return { safe: true, detectedMime: 'image/gif' };
    }
    // WEBP: RIFF....WEBP
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return { safe: true, detectedMime: 'image/webp' };
    }
    // WAV / AVI: RIFF....
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WAVE'
    ) {
      return { safe: true, detectedMime: 'audio/wav' };
    }
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'AVI '
    ) {
      return { safe: true, detectedMime: 'video/x-msvideo' };
    }
    // BMP image: BM
    if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d && ext === '.bmp') {
      return { safe: true, detectedMime: 'image/bmp' };
    }
    // PDF: %PDF-
    if (buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { safe: true, detectedMime: 'application/pdf' };
    }
    // ZIP / OOXML (DOCX / XLSX / PPTX): PK\x03\x04
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06)) {
      if (ext === '.docx') return { safe: true, detectedMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
      if (ext === '.xlsx') return { safe: true, detectedMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
      if (ext === '.pptx') return { safe: true, detectedMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
      return { safe: true, detectedMime: 'application/zip' };
    }
    // Legacy Office OLE Compound Document (D0 CF 11 E0 A1 B1 1A E1)
    if (
      buf.length >= 8 &&
      buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0 &&
      buf[4] === 0xa1 && buf[5] === 0xb1 && buf[6] === 0x1a && buf[7] === 0xe1
    ) {
      return { safe: true, detectedMime: 'application/msword' };
    }
    // MP4 / M4A / QuickTime MOV / HEIC: ....ftyp
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
      if (brand.startsWith('qt')) return { safe: true, detectedMime: 'video/quicktime' };
      if (brand.startsWith('m4a') || ext === '.m4a') return { safe: true, detectedMime: 'audio/mp4' };
      if (brand.startsWith('heic') || brand.startsWith('heix') || brand.startsWith('mif1')) {
        return { safe: true, detectedMime: 'image/heic' };
      }
      return { safe: true, detectedMime: 'video/mp4' };
    }
    // WEBM / MKV: 1A 45 DF A3
    if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return { safe: true, detectedMime: ext === '.mkv' ? 'video/x-matroska' : 'video/webm' };
    }
    // OGG: OggS
    if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') {
      return { safe: true, detectedMime: 'audio/ogg' };
    }
    // FLAC: fLaC
    if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'fLaC') {
      return { safe: true, detectedMime: 'audio/flac' };
    }
    // MP3 / AAC: ID3 or MPEG sync FF FB / FF F3 / FF F2 / FF F1 / FF F9
    if (
      buf.subarray(0, 3).toString('ascii') === 'ID3' ||
      (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
    ) {
      return { safe: true, detectedMime: ext === '.aac' ? 'audio/aac' : 'audio/mpeg' };
    }

    // Plain UTF-8 text documents (.txt, .csv, .md, .json) — reject binary null bytes & HTML/script markup
    const allowedTextExts = new Set(['.txt', '.csv', '.md', '.json', '.log', '.yml', '.yaml']);
    if (allowedTextExts.has(ext)) {
      if (buf.includes(0x00)) {
        return { safe: false, detectedMime: 'application/octet-stream', reason: 'Binary content does not match text extension.' };
      }
      const textLower = buf.toString('utf8').toLowerCase();
      if (/<script\b|<iframe\b|javascript:/i.test(textLower)) {
        return { safe: false, detectedMime: 'text/plain', reason: 'Active script content detected inside text file.' };
      }
      if (ext === '.json') return { safe: true, detectedMime: 'application/json' };
      if (ext === '.csv') return { safe: true, detectedMime: 'text/csv' };
      return { safe: true, detectedMime: 'text/plain' };
    }

    return {
      safe: false,
      detectedMime: 'application/octet-stream',
      reason: 'Unsupported or unverified file signature. Allowed: images, videos, audio, PDF, Office docs, ZIP, TXT/CSV/MD/JSON.',
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// ============================================================================
// Admin Passcode Verification & First-Run Claim Helper
// ============================================================================
export function getAdminAuthStatus(): { mode: 'env' | 'claimed' | 'unclaimed' } {
  const envPasscode = (process.env.VAULT_ADMIN_PASSCODE || '').trim();
  if (envPasscode.length > 0) return { mode: 'env' };
  const row = db.prepare('SELECT id FROM admin_auth WHERE id = 1').get() as { id: number } | undefined;
  return { mode: row ? 'claimed' : 'unclaimed' };
}

export async function claimFirstRunAdminPasscode(passcode: string): Promise<{ ok: boolean; error?: string }> {
  const envPasscode = (process.env.VAULT_ADMIN_PASSCODE || '').trim();
  if (envPasscode.length > 0) {
    return { ok: false, error: 'Admin passcode is already managed by server configuration.' };
  }
  const existing = db.prepare('SELECT id FROM admin_auth WHERE id = 1').get();
  if (existing) {
    return { ok: false, error: 'Admin passcode has already been claimed.' };
  }
  const strength = evaluateAdminPasscodeStrength(passcode);
  if (!strength.valid) {
    return { ok: false, error: strength.reason };
  }
  const hash = await hashSecret(passcode);
  db.prepare('INSERT INTO admin_auth (id, passcode_hash, claimed_at) VALUES (1, ?, ?)').run(
    hash,
    new Date().toISOString()
  );
  return { ok: true };
}

export async function verifyAdminPasscode(passcode: string): Promise<boolean> {
  if (typeof passcode !== 'string' || !passcode) return false;
  const envPasscode = (process.env.VAULT_ADMIN_PASSCODE || '').trim();
  if (envPasscode.length > 0) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPasscode);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const row = db.prepare('SELECT passcode_hash FROM admin_auth WHERE id = 1').get() as
    | { passcode_hash: string }
    | undefined;
  if (!row) return false;
  return verifySecret(passcode, row.passcode_hash);
}

export const VAULT_PATHS = {
  VAULT_DIR,
  STAGING_DIR,
  BACKUP_DIR,
};
