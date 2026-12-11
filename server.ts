import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import {
  CHUNK_MAX_BYTES,
  FOLDER_QUOTA_BYTES,
  MAX_FILE_SIZE_BYTES,
  RESERVED_ROUTE_SLUGS,
  VAULT_PATHS,
  checkRateLimit,
  claimFirstRunAdminPasscode,
  clearRateLimit,
  computeFileSha256,
  db,
  evaluateAdminPasscodeStrength,
  evaluatePasswordStrength,
  generateUniqueFolderSlug,
  getAdminAuthStatus,
  getLastBackupTimestamp,
  hashIp,
  hashSecret,
  inspectUploadedFileContent,
  isFolderSlugAvailable,
  issueAdminSession,
  issueFolderSession,
  issuePersistentAdminCookieToken,
  logAudit,
  logSystemError,
  logUploadFailure,
  recordFailedAttempt,
  resolveConfinedPath,
  runVaultBackup,
  sanitizeFilename,
  scoreFolderSimilarity,
  signDownloadUrlToken,
  slugifyFolderName,
  suggestDuplicateLastCharFolderName,
  verifyAdminPasscode,
  verifyAdminSession,
  verifyDownloadUrlToken,
  verifyFirebaseAdminIdToken,
  verifyFolderSession,
  verifyPersistentAdminCookieToken,
  verifySecret,
} from './server/vault.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type VerificationStatus = 'initiated' | 'pending_verification' | 'verified';

interface DonationRecord {
  id: string;
  amount: number | null;
  currency: 'INR';
  upiId: string;
  verificationStatus: VerificationStatus;
  reportedAt: string;
  verifiedAt: string | null;
  donorName: string | null;
  donorAvatar: string | null;
  publicConsent: boolean;
}

const DATA_DIR = path.resolve(__dirname, 'data');
const DONATIONS_FILE = path.join(DATA_DIR, 'donations.json');

function ensureStorage(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DONATIONS_FILE)) {
    fs.writeFileSync(DONATIONS_FILE, '[]', 'utf8');
  }
}

function readDonations(): DonationRecord[] {
  try {
    ensureStorage();
    const raw = fs.readFileSync(DONATIONS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeDonations(records: DonationRecord[]): void {
  ensureStorage();
  fs.writeFileSync(DONATIONS_FILE, JSON.stringify(records, null, 2), 'utf8');
}

function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

const ADMIN_COOKIE_NAME = 'ft3_admin_sess';
const DEFAULT_PUBLIC_SITE_ORIGIN = 'https://funzytech.github.io/1-1';
const SEO_TITLE = 'Shiv Kumar | Tech & Beyond';
const SEO_DESCRIPTION = 'A Little Space, A Bigger Vision. Created with Purpose, Built for the Future.';
const SEO_PROFILE_REL_PATH = '/assets/aistudio/og_profile_preview.jpg';

function parseCookies(req: express.Request): Record<string, string> {
  const raw = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'string') return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function isSecureRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return xfProto.includes('https');
}

function setAdminSessionCookie(req: express.Request, res: express.Response, method: 'passcode' | 'google'): void {
  const token = issuePersistentAdminCookieToken(method);
  const secure = isSecureRequest(req);
  const attrs = secure
    ? 'Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=None; Partitioned'
    : 'Path=/; Max-Age=604800; HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; ${attrs}`);
}

function clearAdminSessionCookie(req: express.Request, res: express.Response): void {
  const secure = isSecureRequest(req);
  const attrs = secure
    ? 'Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned'
    : 'Path=/; Max-Age=0; HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=; ${attrs}`);
}

function verifySameOriginAdminPost(req: express.Request): boolean {
  const requestedWith = String(req.headers['x-requested-with'] || '');
  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
      if (host && originHost !== host) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return requestedWith === 'FT3-Admin' || Boolean(origin);
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function resolvePublicBaseForSeo(req: express.Request): { canonicalOrigin: string; canonicalBase: string } {
  const envUrl = String(process.env.SITE_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(envUrl)) {
    return { canonicalOrigin: envUrl, canonicalBase: envUrl };
  }
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const isLocalHost = !rawHost || /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(rawHost);
  if (!isLocalHost) {
    const base = `https://${rawHost}`;
    return { canonicalOrigin: base, canonicalBase: base };
  }
  const appUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(appUrl) && !/^(https?:\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0)/i.test(appUrl)) {
    return { canonicalOrigin: appUrl, canonicalBase: appUrl };
  }
  return {
    canonicalOrigin: DEFAULT_PUBLIC_SITE_ORIGIN,
    canonicalBase: DEFAULT_PUBLIC_SITE_ORIGIN,
  };
}

function injectRouteSeoMetadata(html: string, req: express.Request): string {
  const { canonicalBase } = resolvePublicBaseForSeo(req);
  const rawPath = (req.originalUrl || req.url || '/').split('?')[0] || '/';
  const cleanedPath = rawPath.replace(/^\/1-1(?=\/|$)/i, '') || '/';
  const routeSuffix = cleanedPath === '/' ? '/' : cleanedPath;
  const pageUrl = routeSuffix === '/' ? `${canonicalBase}/` : `${canonicalBase}${routeSuffix}`;
  const imageUrl = `${canonicalBase}${SEO_PROFILE_REL_PATH}`;

  return html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(SEO_TITLE)}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${escapeHtmlAttr(SEO_DESCRIPTION)}" />`
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:title" content="${escapeHtmlAttr(SEO_TITLE)}" />`
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:description" content="${escapeHtmlAttr(SEO_DESCRIPTION)}" />`
    )
    .replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:url" content="${escapeHtmlAttr(pageUrl)}" />`
    )
    .replace(
      /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="canonical" href="${escapeHtmlAttr(pageUrl)}" />`
    )
    .replace(
      /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:image" content="${escapeHtmlAttr(imageUrl)}" />`
    )
    .replace(
      /<meta\s+property="og:image:secure_url"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:image:secure_url" content="${escapeHtmlAttr(imageUrl)}" />`
    )
    .replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:title" content="${escapeHtmlAttr(SEO_TITLE)}" />`
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:description" content="${escapeHtmlAttr(SEO_DESCRIPTION)}" />`
    )
    .replace(
      /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:image" content="${escapeHtmlAttr(imageUrl)}" />`
    );
}

function isValidFolderId(id: string): boolean {
  return typeof id === 'string' && (/^fld_[a-zA-Z0-9]{8,24}$/.test(id) || /^[a-z0-9][a-z0-9-]{0,62}$/i.test(id));
}

function resolveFolderRowByIdOrSlug(idOrSlug: string): {
  id: string;
  slug: string | null;
  name: string;
  creatorName: string;
  passwordHash: string;
  creatorKeyHash: string;
  recoveryKeyHash: string;
  isSuspended: number;
  suspendReason: string | null;
  deletedAt: string | null;
  quotaBytes: number;
  createdAt: string;
} | undefined {
  if (!idOrSlug || typeof idOrSlug !== 'string') return undefined;
  const trimmed = idOrSlug.trim();
  const sql = `SELECT id, slug, name, creator_name AS creatorName, password_hash AS passwordHash,
                      creator_key_hash AS creatorKeyHash, recovery_key_hash AS recoveryKeyHash,
                      is_suspended AS isSuspended, suspend_reason AS suspendReason,
                      deleted_at AS deletedAt, quota_bytes AS quotaBytes, created_at AS createdAt
               FROM folders WHERE `;
  if (/^fld_[a-zA-Z0-9]{8,24}$/.test(trimmed)) {
    return db.prepare(`${sql} id = ?`).get(trimmed) as ReturnType<typeof resolveFolderRowByIdOrSlug>;
  }
  return db.prepare(`${sql} LOWER(slug) = LOWER(?)`).get(trimmed) as ReturnType<typeof resolveFolderRowByIdOrSlug>;
}

function isValidFileId(id: string): boolean {
  return typeof id === 'string' && /^fil_[a-zA-Z0-9]{8,24}$/.test(id);
}

function isValidUploadId(id: string): boolean {
  return typeof id === 'string' && /^upl_[a-zA-Z0-9]{8,24}$/.test(id);
}

function getFolderUsageBytes(folderId: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM files WHERE folder_id = ? AND deleted_at IS NULL')
    .get(folderId) as { total: number };
  return Number(row?.total || 0);
}

interface CloudPublicFolderDoc {
  id: string;
  slug: string;
  name: string;
  fileCount: number;
  usedBytes: number;
  createdAt: string;
}

interface CloudFolderVaultDoc {
  id: string;
  slug: string;
  name: string;
  passwordHash: string;
  quotaBytes: number;
  isSuspended: boolean;
  createdAt: string;
}

function getFirebaseRestBase(): { rootUrl: string; apiKey: string } | null {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
      apiKey?: string;
    };
    if (!cfg.projectId || !cfg.firestoreDatabaseId || !cfg.apiKey) return null;
    return {
      rootUrl: `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.firestoreDatabaseId)}/documents`,
      apiKey: cfg.apiKey,
    };
  } catch {
    return null;
  }
}

function decodeFirestoreField(field: Record<string, unknown> | undefined): unknown {
  if (!field || typeof field !== 'object') return undefined;
  if ('stringValue' in field) return field.stringValue;
  if ('integerValue' in field) return Number(field.integerValue);
  if ('doubleValue' in field) return Number(field.doubleValue);
  if ('booleanValue' in field) return Boolean(field.booleanValue);
  if ('timestampValue' in field) return field.timestampValue;
  return undefined;
}

async function fetchFirestorePublicFoldersRest(): Promise<CloudPublicFolderDoc[]> {
  const cfg = getFirebaseRestBase();
  if (!cfg) return [];
  try {
    const res = await fetch(`${cfg.rootUrl}:runQuery?key=${encodeURIComponent(cfg.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'public_folders' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'fileCount' },
              op: 'GREATER_THAN_OR_EQUAL',
              value: { integerValue: '0' },
            },
          },
          limit: 250,
        },
      }),
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{ document?: { name?: string; fields?: Record<string, Record<string, unknown>> } }>;
    if (!Array.isArray(rows)) return [];
    const out: CloudPublicFolderDoc[] = [];
    for (const item of rows) {
      const fields = item?.document?.fields;
      if (!fields) continue;
      const docIdFromPath = String(item.document?.name || '').split('/').pop() || '';
      const id = String(decodeFirestoreField(fields.id) || docIdFromPath);
      const slug = String(decodeFirestoreField(fields.slug) || id);
      const name = String(decodeFirestoreField(fields.name) || '');
      const fileCount = Number(decodeFirestoreField(fields.fileCount) || 0);
      const usedBytes = Number(decodeFirestoreField(fields.usedBytes) || 0);
      const createdAt = String(decodeFirestoreField(fields.createdAt) || new Date().toISOString());
      if (id && name.length >= 2) {
        out.push({ id, slug, name, fileCount, usedBytes, createdAt });
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchFirestoreFolderVaultRest(idOrSlug: string): Promise<CloudFolderVaultDoc | null> {
  const cfg = getFirebaseRestBase();
  if (!cfg) return null;
  const trimmed = idOrSlug.trim();
  if (!trimmed) return null;

  let folderId = /^fld_[a-zA-Z0-9]{8,24}$/.test(trimmed) ? trimmed : '';
  if (!folderId) {
    const pubRows = await fetchFirestorePublicFoldersRest();
    const match = pubRows.find(
      (r) => r.id.toLowerCase() === trimmed.toLowerCase() || r.slug.toLowerCase() === trimmed.toLowerCase()
    );
    if (!match) return null;
    folderId = match.id;
  }

  try {
    const res = await fetch(
      `${cfg.rootUrl}/folder_vaults/${encodeURIComponent(folderId)}?key=${encodeURIComponent(cfg.apiKey)}`
    );
    if (!res.ok) return null;
    const docData = (await res.json()) as { fields?: Record<string, Record<string, unknown>> };
    const fields = docData?.fields;
    if (!fields) return null;
    const id = String(decodeFirestoreField(fields.id) || folderId);
    const slug = String(decodeFirestoreField(fields.slug) || id);
    const name = String(decodeFirestoreField(fields.name) || '');
    const passwordHash = String(decodeFirestoreField(fields.passwordHash) || '');
    const quotaBytes = Number(decodeFirestoreField(fields.quotaBytes) || FOLDER_QUOTA_BYTES);
    const isSuspended = Boolean(decodeFirestoreField(fields.isSuspended));
    const createdAt = String(decodeFirestoreField(fields.createdAt) || new Date().toISOString());
    if (!id || !name || !passwordHash) return null;
    return { id, slug, name, passwordHash, quotaBytes, isSuspended, createdAt };
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const port = 3000;
  const isProduction = process.env.NODE_ENV === 'production';

  // Baseline security headers (keeping iframe preview compatible)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'healthy',
      service: 'FT.3hree Cloud Vault & Donation Server',
      timestamp: new Date().toISOString(),
    });
  });

  // ============================================================================
  // Donation API Endpoints (Preserved)
  // ============================================================================
  app.get('/api/donations/verified', (_req, res) => {
    const records = readDonations();
    const verifiedPublic = records
      .filter(
        (rec) =>
          rec.verificationStatus === 'verified' &&
          rec.publicConsent === true &&
          typeof rec.donorName === 'string' &&
          rec.donorName.trim().length > 0 &&
          typeof rec.donorAvatar === 'string' &&
          rec.donorAvatar.trim().length > 0 &&
          typeof rec.amount === 'number' &&
          rec.amount > 0
      )
      .sort((a, b) => {
        const tA = new Date(a.verifiedAt || a.reportedAt).getTime();
        const tB = new Date(b.verifiedAt || b.reportedAt).getTime();
        return tB - tA;
      })
      .map((rec) => ({
        id: rec.id,
        donorName: rec.donorName,
        donorAvatar: rec.donorAvatar,
        amount: rec.amount,
        verifiedAt: rec.verifiedAt || rec.reportedAt,
      }));

    res.json({ donations: verifiedPublic });
  });

  app.post('/api/donations/report', (req, res) => {
    const rawAmount = req.body?.amount;
    const parsedAmount =
      typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0
        ? Math.round(rawAmount)
        : null;

    const record: DonationRecord = {
      id: `don_${crypto.randomBytes(8).toString('hex')}`,
      amount: parsedAmount,
      currency: 'INR',
      upiId: 'FT.3hree@okaxis',
      verificationStatus: 'pending_verification',
      reportedAt: new Date().toISOString(),
      verifiedAt: null,
      donorName: null,
      donorAvatar: null,
      publicConsent: false,
    };

    const records = readDonations();
    records.push(record);
    writeDonations(records);

    res.status(201).json({
      id: record.id,
      amount: record.amount,
      verificationStatus: record.verificationStatus,
    });
  });

  app.patch('/api/donations/:id/donor', (req, res) => {
    const { id } = req.params;
    const rawName = typeof req.body?.donorName === 'string' ? req.body.donorName.trim() : '';
    const rawAvatar = typeof req.body?.donorAvatar === 'string' ? req.body.donorAvatar.trim() : '';
    const publicConsent = req.body?.publicConsent === true;

    if (!rawName || rawName.length > 60) {
      res.status(400).json({ error: 'Please enter a valid name (1-60 characters).' });
      return;
    }

    if (!rawAvatar || !/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(rawAvatar) || rawAvatar.length > 450_000) {
      res.status(400).json({ error: 'Please upload a valid profile image.' });
      return;
    }

    if (!publicConsent) {
      res.status(400).json({ error: 'Public display consent is required to submit.' });
      return;
    }

    const records = readDonations();
    const index = records.findIndex((r) => r.id === id);

    if (index === -1) {
      res.status(404).json({ error: 'Donation record not found.' });
      return;
    }

    records[index] = {
      ...records[index],
      donorName: rawName,
      donorAvatar: rawAvatar,
      publicConsent: true,
    };

    writeDonations(records);

    res.json({
      id: records[index].id,
      verificationStatus: records[index].verificationStatus,
      saved: true,
    });
  });

  // ============================================================================
  // Cloud Folder Storage API — Public Directory & Creation
  // ============================================================================
  app.get('/api/folders', (req, res) => {
    try {
      const searchRaw = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : '';
      const sortRaw = req.query.sort === 'oldest' ? 'oldest' : 'newest';
      const page = Math.max(1, Math.min(500, parseInt(String(req.query.page || '1'), 10) || 1));
      const limit = Math.max(1, Math.min(24, parseInt(String(req.query.limit || '6'), 10) || 6));
      const offset = (page - 1) * limit;

      const orderDir = sortRaw === 'oldest' ? 'ASC' : 'DESC';
      const likeTerm = `%${searchRaw.replace(/[%_]/g, '')}%`;

      const whereClause = searchRaw
        ? 'WHERE f.deleted_at IS NULL AND f.is_suspended = 0 AND (f.name LIKE ? OR f.slug LIKE ? OR f.id LIKE ?)'
        : 'WHERE f.deleted_at IS NULL AND f.is_suspended = 0';

      const countRow = (
        searchRaw
          ? db.prepare(`SELECT COUNT(*) AS cnt FROM folders f ${whereClause}`).get(likeTerm, likeTerm, likeTerm)
          : db.prepare(`SELECT COUNT(*) AS cnt FROM folders f ${whereClause}`).get()
      ) as { cnt: number };

      const total = Number(countRow?.cnt || 0);

      const sql = `
        SELECT
          f.id,
          COALESCE(f.slug, f.id) AS slug,
          f.name,
          f.created_at AS createdAt,
          f.quota_bytes AS quotaBytes,
          (SELECT COUNT(*) FROM files fl WHERE fl.folder_id = f.id AND fl.deleted_at IS NULL) AS fileCount,
          (SELECT COALESCE(SUM(fl.size_bytes), 0) FROM files fl WHERE fl.folder_id = f.id AND fl.deleted_at IS NULL) AS usedBytes
        FROM folders f
        ${whereClause}
        ORDER BY f.created_at ${orderDir}
        LIMIT ? OFFSET ?
      `;

      const rows = (
        searchRaw
          ? db.prepare(sql).all(likeTerm, likeTerm, likeTerm, limit, offset)
          : db.prepare(sql).all(limit, offset)
      ) as Array<{
        id: string;
        slug: string;
        name: string;
        createdAt: string;
        quotaBytes: number;
        fileCount: number;
        usedBytes: number;
      }>;

      res.json({
        folders: rows.map((r) => ({
          ...r,
          passwordProtected: true,
        })),
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      });
    } catch (err) {
      logSystemError('list_folders', err);
      res.status(500).json({ error: 'Unable to load folder directory.' });
    }
  });

  // Smart Fuzzy Similar-Name Search for "View your folder"
  app.get('/api/folders/search', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
      const allRows = db
        .prepare(
          `SELECT
             f.id,
             COALESCE(f.slug, f.id) AS slug,
             f.name,
             f.created_at AS createdAt,
             f.quota_bytes AS quotaBytes,
             (SELECT COUNT(*) FROM files fl WHERE fl.folder_id = f.id AND fl.deleted_at IS NULL) AS fileCount,
             (SELECT COALESCE(SUM(fl.size_bytes), 0) FROM files fl WHERE fl.folder_id = f.id AND fl.deleted_at IS NULL) AS usedBytes
           FROM folders f
           WHERE f.deleted_at IS NULL AND f.is_suspended = 0
           ORDER BY f.created_at DESC
           LIMIT 300`
        )
        .all() as Array<{
        id: string;
        slug: string;
        name: string;
        createdAt: string;
        quotaBytes: number;
        fileCount: number;
        usedBytes: number;
      }>;

      if (!q) {
        res.json({ folders: [] });
        return;
      }

      const scored = allRows
        .map((row) => ({
          ...row,
          passwordProtected: true,
          matchScore: scoreFolderSimilarity(q, row.name, row.slug),
        }))
        .filter((row) => row.matchScore >= 40)
        .sort((a, b) => b.matchScore - a.matchScore || b.createdAt.localeCompare(a.createdAt))
        .slice(0, 12);

      res.json({ folders: scored });
    } catch (err) {
      logSystemError('search_folders', err);
      res.status(500).json({ error: 'Unable to search folders.' });
    }
  });

  app.get('/api/folders/check-username', async (req, res) => {
    try {
      const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      if (name.length < 2 || name.length > 80) {
        res.status(400).json({ error: 'Folder username must be 2 to 80 characters.' });
        return;
      }

      const check = isFolderSlugAvailable(name);
      const cloudFolders = await fetchFirestorePublicFoldersRest();
      const cloudTaken = (targetName: string, targetSlug: string) =>
        cloudFolders.some(
          (cf) =>
            cf.slug.toLowerCase() === targetSlug.toLowerCase() ||
            cf.name.toLowerCase() === targetName.toLowerCase()
        );

      if (check.available && !cloudTaken(name, check.slug)) {
        res.json({
          available: true,
          slug: check.slug,
          suggestedName: name,
          suggestedSlug: check.slug,
        });
        return;
      }

      let candidate = suggestDuplicateLastCharFolderName(name);
      const lastChar = name.slice(-1);
      const repeatChar = /[a-zA-Z0-9]/.test(lastChar) ? lastChar : candidate.slug.slice(-1) || 'a';
      let guard = 0;
      while (
        guard < 20 &&
        (!isFolderSlugAvailable(candidate.name).available || cloudTaken(candidate.name, candidate.slug))
      ) {
        const nextName = `${candidate.name}${repeatChar}`.slice(0, 80);
        candidate = { name: nextName, slug: slugifyFolderName(nextName) };
        guard++;
      }

      res.json({
        available: false,
        slug: check.slug,
        suggestedName: candidate.name,
        suggestedSlug: candidate.slug,
      });
    } catch (err) {
      logSystemError('check_username', err);
      res.status(500).json({ error: 'Could not check username availability.' });
    }
  });

  app.post('/api/folders', async (req, res) => {
    const ip = getClientIp(req);
    const rateKey = `create:${hashIp(ip)}`;
    const rateCheck = checkRateLimit(rateKey);
    if (!rateCheck.allowed) {
      res.status(429).json({ error: `Too many requests. Please wait ${rateCheck.retryAfterSec}s.` });
      return;
    }

    try {
      const rawIdempotencyKey =
        typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
      const idempotencyKey = /^[a-zA-Z0-9_-]{8,80}$/.test(rawIdempotencyKey) ? rawIdempotencyKey : null;

      if (idempotencyKey) {
        const existingIdempotent = db
          .prepare(
            `SELECT id, slug, name, creator_name AS creatorName, created_at AS createdAt, quota_bytes AS quotaBytes
             FROM folders WHERE idempotency_key = ? AND deleted_at IS NULL`
          )
          .get(idempotencyKey) as
          | { id: string; slug: string; name: string; creatorName: string; createdAt: string; quotaBytes: number }
          | undefined;
        if (existingIdempotent) {
          res.status(200).json({
            folder: {
              ...existingIdempotent,
              slug: existingIdempotent.slug || existingIdempotent.id,
              fileCount: 0,
              usedBytes: 0,
              passwordProtected: true,
            },
            sessionToken: null,
          });
          return;
        }
      }

      const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const rawCreator = typeof req.body?.creatorName === 'string' ? req.body.creatorName.trim() : '';
      const creatorName = rawCreator.length >= 2 ? rawCreator.slice(0, 60) : 'FT.3';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const allowDuplicateSuffix = req.body?.allowDuplicateSuffix === true;

      if (rawName.length < 2 || rawName.length > 80) {
        res.status(400).json({ error: 'Folder username must be 2 to 80 characters.' });
        return;
      }

      const pwEval = evaluatePasswordStrength(password);
      if (!pwEval.valid) {
        res.status(400).json({ error: pwEval.reason });
        return;
      }

      const check = isFolderSlugAvailable(rawName);
      let finalName = rawName;
      let slug = check.slug;

      if (!check.available) {
        const suggestion = suggestDuplicateLastCharFolderName(rawName);
        if (!allowDuplicateSuffix) {
          res.status(409).json({
            error: 'Not Available',
            code: 'NOT_AVAILABLE',
            suggestedName: suggestion.name,
            suggestedSlug: suggestion.slug,
          });
          return;
        }
        finalName = suggestion.name;
        slug = suggestion.slug;
      }

      const folderId = `fld_${crypto.randomBytes(6).toString('hex')}`;
      const creatorKey = `crt_${crypto.randomBytes(12).toString('base64url')}`;
      const recoveryKey = `rec_${crypto.randomBytes(16).toString('base64url')}`;

      const [passwordHash, creatorKeyHash, recoveryKeyHash] = await Promise.all([
        hashSecret(password),
        hashSecret(creatorKey),
        hashSecret(recoveryKey),
      ]);

      const nowIso = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO folders (
            id, slug, name, creator_name, password_hash, creator_key_hash, recovery_key_hash,
            quota_bytes, is_suspended, deleted_at, idempotency_key, password_locked_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?)`
        ).run(
          folderId,
          slug,
          finalName,
          creatorName,
          passwordHash,
          creatorKeyHash,
          recoveryKeyHash,
          FOLDER_QUOTA_BYTES,
          idempotencyKey,
          nowIso,
          nowIso,
          nowIso
        );
        db.exec('COMMIT');
      } catch (txErr) {
        db.exec('ROLLBACK');
        throw txErr;
      }

      logAudit(folderId, 'creator', 'folder_created', `Folder "${finalName}" (${slug}) created (strictly locked)`, ip);

      res.status(201).json({
        folder: {
          id: folderId,
          slug,
          name: finalName,
          creatorName,
          createdAt: nowIso,
          quotaBytes: FOLDER_QUOTA_BYTES,
          fileCount: 0,
          usedBytes: 0,
          passwordProtected: true,
        },
        sessionToken: null,
      });
    } catch (err) {
      logSystemError('create_folder', err);
      res.status(500).json({ error: 'Failed to create secure folder.' });
    }
  });

  app.get('/api/folders/:folderId/meta', (req, res) => {
    const { folderId: idOrSlug } = req.params;
    const row = resolveFolderRowByIdOrSlug(idOrSlug);

    if (!row || row.deletedAt) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    if (row.isSuspended) {
      res.status(403).json({
        error: row.suspendReason
          ? `This folder has been suspended: ${row.suspendReason}`
          : 'This folder has been suspended by an administrator.',
        suspended: true,
      });
      return;
    }

    res.json({
      folder: {
        id: row.id,
        slug: row.slug || row.id,
        name: row.name,
        createdAt: row.createdAt,
        quotaBytes: row.quotaBytes,
        passwordProtected: true,
      },
    });
  });

  app.patch('/api/folders/:folderId', (req, res) => {
    const resolved = resolveFolderRowByIdOrSlug(req.params.folderId);
    if (!resolved || resolved.deletedAt) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, resolved.id);
    if (!session) {
      res.status(403).json({ error: 'Unlock this folder with its password to rename it.' });
      return;
    }

    const nextName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (nextName.length < 2 || nextName.length > 80) {
      res.status(400).json({ error: 'Folder name must be 2 to 80 characters.' });
      return;
    }

    const nowIso = new Date().toISOString();
    // Preserve permanent URL slug while updating display name
    db.prepare('UPDATE folders SET name = ?, updated_at = ? WHERE id = ?').run(nextName, nowIso, resolved.id);
    logAudit(resolved.id, session.role, 'folder_renamed', `Renamed folder "${resolved.name}" -> "${nextName}" (slug preserved)`, getClientIp(req));

    res.json({
      folder: {
        id: resolved.id,
        slug: resolved.slug || resolved.id,
        name: nextName,
        createdAt: resolved.createdAt,
        quotaBytes: resolved.quotaBytes,
        usedBytes: getFolderUsageBytes(resolved.id),
        passwordProtected: true,
      },
    });
  });

  // ============================================================================
  // Password & Creator/Recovery Unlock (with Rate Limiting + Lockouts)
  // ============================================================================
  app.post('/api/folders/:folderId/unlock', async (req, res) => {
    const resolvedFolder = resolveFolderRowByIdOrSlug(req.params.folderId);
    if (!resolvedFolder || resolvedFolder.deletedAt) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }
    const folderId = resolvedFolder.id;

    const ip = getClientIp(req);
    const rateKey = `unlock:${folderId}:${hashIp(ip)}`;
    const rateCheck = checkRateLimit(rateKey);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many incorrect attempts. Try again in ${rateCheck.retryAfterSec}s.`,
        retryAfterSec: rateCheck.retryAfterSec,
      });
      return;
    }

    try {
      const mode = req.body?.mode === 'creator' ? 'creator' : 'visitor';
      const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
      if (!secret) {
        res.status(400).json({ error: 'Password or key is required.' });
        return;
      }

      const folder = db
        .prepare(
          `SELECT id, name, creator_name AS creatorName, password_hash AS passwordHash,
                  creator_key_hash AS creatorKeyHash, recovery_key_hash AS recoveryKeyHash,
                  is_suspended AS isSuspended, deleted_at AS deletedAt, quota_bytes AS quotaBytes, created_at AS createdAt
           FROM folders WHERE id = ?`
        )
        .get(folderId) as
        | {
            id: string;
            name: string;
            creatorName: string;
            passwordHash: string;
            creatorKeyHash: string;
            recoveryKeyHash: string;
            isSuspended: number;
            deletedAt: string | null;
            quotaBytes: number;
            createdAt: string;
          }
        | undefined;

      if (!folder || folder.deletedAt) {
        res.status(404).json({ error: 'Folder not found.' });
        return;
      }
      if (folder.isSuspended) {
        res.status(403).json({ error: 'This folder is currently suspended.' });
        return;
      }

      let grantedRole: 'visitor' | 'creator' | null = null;
      if (mode === 'creator') {
        const isCreatorKey = await verifySecret(secret.trim(), folder.creatorKeyHash);
        const isRecoveryKey = !isCreatorKey && (await verifySecret(secret.trim(), folder.recoveryKeyHash));
        if (isCreatorKey || isRecoveryKey) {
          grantedRole = 'creator';
        }
      } else {
        const isVisitorPw = await verifySecret(secret, folder.passwordHash);
        if (isVisitorPw) {
          grantedRole = 'visitor';
        }
      }

      if (!grantedRole) {
        const fail = recordFailedAttempt(rateKey);
        logAudit(folderId, mode, 'unlock_failed', `Failed ${mode} unlock attempt`, ip);
        res.status(fail.locked ? 429 : 401).json({
          error: fail.locked
            ? `Too many incorrect attempts. Locked for ${fail.retryAfterSec}s.`
            : `Incorrect ${mode === 'creator' ? 'creator/recovery key' : 'password'}. ${fail.remaining} attempt(s) remaining.`,
          retryAfterSec: fail.retryAfterSec,
        });
        return;
      }

      clearRateLimit(rateKey);
      const sessionToken = issueFolderSession(folderId, grantedRole);
      logAudit(folderId, grantedRole, 'folder_unlocked', `Unlocked as ${grantedRole}`, ip);

      res.json({
        role: grantedRole,
        sessionToken,
        folder: {
          id: folder.id,
          slug: resolvedFolder.slug || folder.id,
          name: folder.name,
          creatorName: folder.creatorName,
          createdAt: folder.createdAt,
          quotaBytes: folder.quotaBytes,
        },
      });
    } catch (err) {
      logSystemError('unlock_folder', err);
      res.status(500).json({ error: 'Verification failed due to a server error.' });
    }
  });

  app.post('/api/folders/:folderId/restore-unlock', async (req, res) => {
    const idOrSlug = String(req.params.folderId || '').trim();
    if (!idOrSlug) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    // Never overwrite an already-present SQLite folder
    const existingLocal = resolveFolderRowByIdOrSlug(idOrSlug);
    if (existingLocal && !existingLocal.deletedAt) {
      res.status(409).json({ error: 'Folder already exists locally. Retry unlock directly.' });
      return;
    }

    const ip = getClientIp(req);
    const rateKey = `restore_unlock:${idOrSlug.toLowerCase()}:${hashIp(ip)}`;
    const rateCheck = checkRateLimit(rateKey);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many incorrect attempts. Try again in ${rateCheck.retryAfterSec}s.`,
        retryAfterSec: rateCheck.retryAfterSec,
      });
      return;
    }

    try {
      const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
      if (!secret) {
        res.status(400).json({ error: 'Password is required.' });
        return;
      }

      const cloudVault = await fetchFirestoreFolderVaultRest(idOrSlug);
      if (!cloudVault) {
        res.status(404).json({ error: 'Folder lock record is unavailable on this server.' });
        return;
      }
      if (cloudVault.isSuspended) {
        res.status(403).json({ error: 'This folder is currently suspended.' });
        return;
      }

      const isValidPw = await verifySecret(secret, cloudVault.passwordHash);
      if (!isValidPw) {
        const fail = recordFailedAttempt(rateKey);
        logAudit(cloudVault.id, 'visitor', 'unlock_failed', 'Failed cloud restore-unlock attempt', ip);
        res.status(fail.locked ? 429 : 401).json({
          error: fail.locked
            ? `Too many incorrect attempts. Locked for ${fail.retryAfterSec}s.`
            : `Incorrect password. ${fail.remaining} attempt(s) remaining.`,
          retryAfterSec: fail.retryAfterSec,
        });
        return;
      }

      clearRateLimit(rateKey);

      const placeholderKeyHash = await hashSecret(`cloud_restored_${crypto.randomBytes(16).toString('hex')}`);
      const placeholderRecHash = await hashSecret(`cloud_restored_rec_${crypto.randomBytes(16).toString('hex')}`);
      const nowIso = new Date().toISOString();

      db.prepare(
        `INSERT OR IGNORE INTO folders (
          id, slug, name, creator_name, password_hash, creator_key_hash, recovery_key_hash,
          quota_bytes, is_suspended, deleted_at, password_locked_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)`
      ).run(
        cloudVault.id,
        cloudVault.slug,
        cloudVault.name,
        'FT.3',
        cloudVault.passwordHash,
        placeholderKeyHash,
        placeholderRecHash,
        cloudVault.quotaBytes || FOLDER_QUOTA_BYTES,
        cloudVault.createdAt,
        cloudVault.createdAt,
        nowIso
      );

      const sessionToken = issueFolderSession(cloudVault.id, 'visitor');
      logAudit(cloudVault.id, 'visitor', 'folder_restored_unlocked', `Restored and unlocked folder "${cloudVault.name}" from Firestore vault`, ip);

      res.json({
        role: 'visitor',
        sessionToken,
        folder: {
          id: cloudVault.id,
          slug: cloudVault.slug,
          name: cloudVault.name,
          creatorName: 'FT.3',
          createdAt: cloudVault.createdAt,
          quotaBytes: cloudVault.quotaBytes || FOLDER_QUOTA_BYTES,
        },
      });
    } catch (err) {
      logSystemError('restore_unlock_folder', err);
      res.status(500).json({ error: 'Verification failed due to a server error.' });
    }
  });

  app.post('/api/folders/:folderId/recover-password', (_req, res) => {
    res.status(403).json({
      error: 'Password reset is restricted. Only an administrator can reset a forgotten folder password.',
    });
  });

  app.post('/api/folders/:folderId/change-password', async (req, res) => {
    const { folderId } = req.params;
    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session || session.role !== 'creator') {
      res.status(403).json({ error: 'Creator authorization required.' });
      return;
    }

    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    const pwEval = evaluatePasswordStrength(newPassword);
    if (!pwEval.valid) {
      res.status(400).json({ error: pwEval.reason });
      return;
    }

    const nextHash = await hashSecret(newPassword);
    db.prepare('UPDATE folders SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      nextHash,
      new Date().toISOString(),
      folderId
    );
    logAudit(folderId, 'creator', 'password_changed', 'Creator updated folder visitor password', getClientIp(req));
    res.json({ updated: true });
  });

  // ============================================================================
  // File Listing, Search, Sort & Trash (Session-Authorized)
  // ============================================================================
  app.get('/api/folders/:folderId/files', (req, res) => {
    const { folderId } = req.params;
    if (!isValidFolderId(folderId)) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session) {
      res.status(401).json({ error: 'Folder session expired or unauthorized. Please unlock again.' });
      return;
    }

    const folder = db
      .prepare('SELECT id, COALESCE(slug, id) AS slug, name, creator_name AS creatorName, quota_bytes AS quotaBytes, is_suspended AS isSuspended, deleted_at AS deletedAt, created_at AS createdAt FROM folders WHERE id = ?')
      .get(folderId) as
      | {
          id: string;
          slug: string;
          name: string;
          creatorName: string;
          quotaBytes: number;
          isSuspended: number;
          deletedAt: string | null;
          createdAt: string;
        }
      | undefined;

    if (!folder || folder.deletedAt || folder.isSuspended) {
      res.status(403).json({ error: 'Folder is unavailable.' });
      return;
    }

    const showTrash = req.query.trash === '1';
    if (showTrash && session.role !== 'creator') {
      res.status(403).json({ error: 'Only the Creator can view Trash.' });
      return;
    }

    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : '';
    const sort = String(req.query.sort || 'newest');
    let orderSql = 'created_at DESC';
    if (sort === 'oldest') orderSql = 'created_at ASC';
    else if (sort === 'name') orderSql = 'safe_name COLLATE NOCASE ASC';
    else if (sort === 'size') orderSql = 'size_bytes DESC';

    const trashFilter = showTrash ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL';
    const likeTerm = `%${search.replace(/[%_]/g, '')}%`;

    const files = (
      search
        ? db
            .prepare(
              `SELECT id, folder_id AS folderId, safe_name AS name, size_bytes AS sizeBytes, detected_mime AS mimeType,
                      sha256, deleted_at AS deletedAt, created_at AS createdAt, updated_at AS updatedAt
               FROM files WHERE folder_id = ? AND ${trashFilter} AND safe_name LIKE ? ORDER BY ${orderSql}`
            )
            .all(folderId, likeTerm)
        : db
            .prepare(
              `SELECT id, folder_id AS folderId, safe_name AS name, size_bytes AS sizeBytes, detected_mime AS mimeType,
                      sha256, deleted_at AS deletedAt, created_at AS createdAt, updated_at AS updatedAt
               FROM files WHERE folder_id = ? AND ${trashFilter} ORDER BY ${orderSql}`
            )
            .all(folderId)
    ) as Array<{
      id: string;
      folderId: string;
      name: string;
      sizeBytes: number;
      mimeType: string;
      sha256: string;
      deletedAt: string | null;
      createdAt: string;
      updatedAt: string;
    }>;

    const usedBytes = getFolderUsageBytes(folderId);

    res.json({
      role: session.role,
      folder: {
        ...folder,
        usedBytes,
      },
      files: files.map((f) => ({
        ...f,
        checksumShort: f.sha256.slice(0, 12),
      })),
    });
  });

  // ============================================================================
  // Resumable Chunked Upload Workflow (Creator Only, Magic-Byte + SHA-256 Verified)
  // ============================================================================
  app.post('/api/folders/:folderId/uploads/init', (req, res) => {
    const { folderId } = req.params;
    if (!isValidFolderId(folderId)) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session) {
      res.status(403).json({ error: 'Unlock this folder with its password to upload files.' });
      return;
    }

    const rawName = typeof req.body?.fileName === 'string' ? req.body.fileName : '';
    let safeName = sanitizeFilename(rawName);
    const expectedSize = Number(req.body?.sizeBytes);
    const expectedSha256 =
      typeof req.body?.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(req.body.sha256)
        ? req.body.sha256.toLowerCase()
        : null;

    if (!Number.isFinite(expectedSize) || expectedSize <= 0 || expectedSize > MAX_FILE_SIZE_BYTES) {
      logUploadFailure(folderId, safeName, 'File size out of allowed bounds (1B - 2GB)', Number(expectedSize) || 0);
      res.status(400).json({ error: 'File must be between 1 byte and 2 GB.' });
      return;
    }

    const folder = db
      .prepare('SELECT quota_bytes AS quotaBytes, is_suspended AS isSuspended, deleted_at AS deletedAt FROM folders WHERE id = ?')
      .get(folderId) as { quotaBytes: number; isSuspended: number; deletedAt: string | null } | undefined;

    if (!folder || folder.deletedAt || folder.isSuspended) {
      res.status(403).json({ error: 'Folder is unavailable for uploads.' });
      return;
    }

    const usedBytes = getFolderUsageBytes(folderId);
    if (usedBytes + expectedSize > Math.max(folder.quotaBytes, FOLDER_QUOTA_BYTES)) {
      logUploadFailure(folderId, safeName, 'Folder storage quota exceeded', expectedSize);
      res.status(413).json({ error: 'Folder storage limit reached.' });
      return;
    }

    if (expectedSha256) {
      const duplicate = db
        .prepare(
          'SELECT id, safe_name AS safeName FROM files WHERE folder_id = ? AND deleted_at IS NULL AND sha256 = ? AND size_bytes = ? AND LOWER(safe_name) = LOWER(?)'
        )
        .get(folderId, expectedSha256, expectedSize, safeName) as { id: string; safeName: string } | undefined;
      if (duplicate) {
        res.status(409).json({
          error: `"${duplicate.safeName}" already exists in this folder with identical content.`,
          duplicate: true,
        });
        return;
      }
    }

    // Never silently overwrite a different file with the same name: preserve both by uniquifying suffix
    const existingFile = db
      .prepare('SELECT id FROM files WHERE folder_id = ? AND safe_name = ? AND deleted_at IS NULL')
      .get(folderId, safeName);
    if (existingFile) {
      const ext = path.extname(safeName);
      const base = safeName.slice(0, safeName.length - ext.length);
      let idx = 2;
      while (
        db.prepare('SELECT id FROM files WHERE folder_id = ? AND safe_name = ? AND deleted_at IS NULL').get(folderId, `${base} (${idx})${ext}`)
      ) {
        idx++;
      }
      safeName = `${base} (${idx})${ext}`;
    }

    const sessionId = `upl_${crypto.randomBytes(8).toString('hex')}`;
    const stagingKey = `${sessionId}_${crypto.randomBytes(4).toString('hex')}.part`;
    const stagingPath = resolveConfinedPath(VAULT_PATHS.STAGING_DIR, stagingKey);
    fs.writeFileSync(stagingPath, Buffer.alloc(0));

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO upload_sessions (
        id, folder_id, original_name, safe_name, expected_size, expected_sha256,
        bytes_received, staging_key, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'in_progress', ?, ?)`
    ).run(sessionId, folderId, rawName.slice(0, 140), safeName, expectedSize, expectedSha256, stagingKey, nowIso, nowIso);

    res.status(201).json({
      uploadId: sessionId,
      safeName,
      bytesReceived: 0,
      chunkSize: 4 * 1024 * 1024,
    });
  });

  app.get('/api/uploads/:uploadId/status', (req, res) => {
    const { uploadId } = req.params;
    if (!isValidUploadId(uploadId)) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }

    const row = db
      .prepare('SELECT id, folder_id AS folderId, bytes_received AS bytesReceived, expected_size AS expectedSize, status FROM upload_sessions WHERE id = ?')
      .get(uploadId) as
      | { id: string; folderId: string; bytesReceived: number; expectedSize: number; status: string }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, row.folderId);
    if (!session) {
      res.status(403).json({ error: 'Unlock folder to check upload status.' });
      return;
    }

    res.json(row);
  });

  app.put(
    '/api/uploads/:uploadId/chunk',
    express.raw({ type: 'application/octet-stream', limit: `${CHUNK_MAX_BYTES + 4096}` }),
    (req, res) => {
      const { uploadId } = req.params;
      if (!isValidUploadId(uploadId)) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }

      const row = db
        .prepare(
          'SELECT id, folder_id AS folderId, safe_name AS safeName, expected_size AS expectedSize, bytes_received AS bytesReceived, staging_key AS stagingKey, status FROM upload_sessions WHERE id = ?'
        )
        .get(uploadId) as
        | {
            id: string;
            folderId: string;
            safeName: string;
            expectedSize: number;
            bytesReceived: number;
            stagingKey: string;
            status: string;
          }
        | undefined;

      if (!row || row.status !== 'in_progress') {
        res.status(404).json({ error: 'Upload session is not active.' });
        return;
      }

      const session = verifyFolderSession(req.headers.authorization, row.folderId);
      if (!session) {
        res.status(403).json({ error: 'Folder authorization required.' });
        return;
      }

      const offset = Number(req.query.offset);
      const chunk = req.body;
      if (!Buffer.isBuffer(chunk) || chunk.length === 0 || !Number.isFinite(offset) || offset < 0) {
        res.status(400).json({ error: 'Invalid chunk payload or offset.' });
        return;
      }

      // Idempotent resume: if client resends an already-written offset cleanly match or expect exact continuation
      if (offset !== row.bytesReceived) {
        res.status(409).json({
          error: 'Chunk offset mismatch; resume from bytesReceived.',
          bytesReceived: row.bytesReceived,
        });
        return;
      }

      if (row.bytesReceived + chunk.length > row.expectedSize) {
        logUploadFailure(row.folderId, row.safeName, 'Chunk exceeds declared expected_size', row.expectedSize);
        res.status(400).json({ error: 'Upload payload exceeds declared file size.' });
        return;
      }

      try {
        const stagingPath = resolveConfinedPath(VAULT_PATHS.STAGING_DIR, row.stagingKey);
        fs.appendFileSync(stagingPath, chunk);
        const newBytes = row.bytesReceived + chunk.length;

        db.prepare('UPDATE upload_sessions SET bytes_received = ?, updated_at = ? WHERE id = ?').run(
          newBytes,
          new Date().toISOString(),
          uploadId
        );

        res.json({ bytesReceived: newBytes, expectedSize: row.expectedSize });
      } catch (err) {
        logSystemError('upload_chunk', err);
        res.status(500).json({ error: 'Failed writing chunk.' });
      }
    }
  );

  app.post('/api/uploads/:uploadId/complete', async (req, res) => {
    const { uploadId } = req.params;
    if (!isValidUploadId(uploadId)) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT id, folder_id AS folderId, original_name AS originalName, safe_name AS safeName,
                expected_size AS expectedSize, expected_sha256 AS expectedSha256,
                bytes_received AS bytesReceived, staging_key AS stagingKey, status
         FROM upload_sessions WHERE id = ?`
      )
      .get(uploadId) as
      | {
          id: string;
          folderId: string;
          originalName: string;
          safeName: string;
          expectedSize: number;
          expectedSha256: string | null;
          bytesReceived: number;
          stagingKey: string;
          status: string;
        }
      | undefined;

    if (!row || row.status !== 'in_progress') {
      res.status(404).json({ error: 'Upload session not active.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, row.folderId);
    if (!session) {
      res.status(403).json({ error: 'Folder authorization required.' });
      return;
    }

    const stagingPath = resolveConfinedPath(VAULT_PATHS.STAGING_DIR, row.stagingKey);
    const cleanupIncomplete = (reason: string) => {
      try {
        if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      } catch {}
      db.prepare("UPDATE upload_sessions SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?").run(
        reason,
        new Date().toISOString(),
        uploadId
      );
      logUploadFailure(row.folderId, row.safeName, reason, row.expectedSize);
    };

    if (!fs.existsSync(stagingPath)) {
      cleanupIncomplete('Staging file missing');
      res.status(400).json({ error: 'Upload staging data missing.' });
      return;
    }

    const actualSize = fs.statSync(stagingPath).size;
    if (actualSize !== row.expectedSize || row.bytesReceived !== row.expectedSize) {
      cleanupIncomplete(`Incomplete upload (${actualSize}/${row.expectedSize} bytes)`);
      res.status(400).json({ error: 'Upload is incomplete. Please retry.' });
      return;
    }

    try {
      // 1. Server-side magic-byte & anti-malware content verification
      const inspection = inspectUploadedFileContent(stagingPath, row.safeName);
      if (!inspection.safe) {
        cleanupIncomplete(inspection.reason || 'Content failed security verification');
        res.status(415).json({ error: inspection.reason || 'File blocked by content security verification.' });
        return;
      }

      // 2. Compute & verify SHA-256 checksum
      const sha256 = await computeFileSha256(stagingPath);
      if (row.expectedSha256 && sha256 !== row.expectedSha256) {
        cleanupIncomplete('SHA-256 integrity checksum mismatch');
        res.status(400).json({ error: 'File integrity checksum mismatch. Please retry upload.' });
        return;
      }

      // 3. Move to private isolated vault storage with opaque storage key & commit DB transaction
      const fileId = `fil_${crypto.randomBytes(6).toString('hex')}`;
      const storageKey = `${crypto.randomUUID()}.bin`;
      const vaultPath = resolveConfinedPath(VAULT_PATHS.VAULT_DIR, storageKey);
      const nowIso = new Date().toISOString();

      fs.renameSync(stagingPath, vaultPath);

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO files (
            id, folder_id, original_name, safe_name, storage_key, size_bytes,
            detected_mime, sha256, deleted_at, deleted_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`
        ).run(
          fileId,
          row.folderId,
          row.originalName,
          row.safeName,
          storageKey,
          actualSize,
          inspection.detectedMime,
          sha256,
          nowIso,
          nowIso
        );

        db.prepare("UPDATE upload_sessions SET status = 'completed', updated_at = ? WHERE id = ?").run(nowIso, uploadId);
        db.exec('COMMIT');
      } catch (txErr) {
        db.exec('ROLLBACK');
        if (fs.existsSync(vaultPath)) fs.unlinkSync(vaultPath);
        throw txErr;
      }

      logAudit(row.folderId, 'creator', 'file_uploaded', `Uploaded ${row.safeName} (${actualSize}B, ${inspection.detectedMime})`, getClientIp(req));

      res.status(201).json({
        file: {
          id: fileId,
          folderId: row.folderId,
          name: row.safeName,
          sizeBytes: actualSize,
          mimeType: inspection.detectedMime,
          sha256,
          checksumShort: sha256.slice(0, 12),
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
    } catch (err) {
      logSystemError('complete_upload', err);
      res.status(500).json({ error: 'Failed verifying and finalizing uploaded file.' });
    }
  });

  // ============================================================================
  // Signed Short-Lived File Download & Preview (Never Direct Public Access)
  // ============================================================================
  app.get('/api/folders/:folderId/files/:fileId/sign', (req, res) => {
    const { folderId, fileId } = req.params;
    if (!isValidFolderId(folderId) || !isValidFileId(fileId)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const file = db
      .prepare('SELECT id, safe_name AS name, detected_mime AS mimeType, size_bytes AS sizeBytes FROM files WHERE id = ? AND folder_id = ? AND deleted_at IS NULL')
      .get(fileId, folderId) as { id: string; name: string; mimeType: string; sizeBytes: number } | undefined;

    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const mode = req.query.mode === 'preview' ? 'preview' : 'download';
    const { exp, sig } = signDownloadUrlToken(fileId, folderId, mode);
    const url = `/api/files/${encodeURIComponent(fileId)}/stream?folderId=${encodeURIComponent(folderId)}&mode=${mode}&exp=${exp}&sig=${encodeURIComponent(sig)}`;

    logAudit(folderId, session.role, `file_${mode}_signed`, `Signed ${mode} URL for ${file.name}`, getClientIp(req));
    res.json({ url, expiresAt: exp, mimeType: file.mimeType, name: file.name, sizeBytes: file.sizeBytes });
  });

  app.get('/api/files/:fileId/stream', (req, res) => {
    const { fileId } = req.params;
    const folderId = String(req.query.folderId || '');
    const mode = req.query.mode === 'preview' ? 'preview' : 'download';
    const expStr = String(req.query.exp || '');
    const sigStr = String(req.query.sig || '');

    if (!isValidFileId(fileId) || !isValidFolderId(folderId)) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }

    if (!verifyDownloadUrlToken(fileId, folderId, mode, expStr, sigStr)) {
      res.status(403).json({ error: 'Signed file URL expired or invalid.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT fl.safe_name AS name, fl.storage_key AS storageKey, fl.detected_mime AS mimeType, fl.size_bytes AS sizeBytes,
                f.is_suspended AS isSuspended, f.deleted_at AS folderDeletedAt
         FROM files fl JOIN folders f ON f.id = fl.folder_id
         WHERE fl.id = ? AND fl.folder_id = ? AND fl.deleted_at IS NULL`
      )
      .get(fileId, folderId) as
      | {
          name: string;
          storageKey: string;
          mimeType: string;
          sizeBytes: number;
          isSuspended: number;
          folderDeletedAt: string | null;
        }
      | undefined;

    if (!row || row.folderDeletedAt || row.isSuspended) {
      res.status(404).json({ error: 'File unavailable.' });
      return;
    }

    try {
      const vaultPath = resolveConfinedPath(VAULT_PATHS.VAULT_DIR, row.storageKey);
      if (!fs.existsSync(vaultPath)) {
        res.status(404).json({ error: 'File data missing from storage.' });
        return;
      }

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', row.mimeType || 'application/octet-stream');
      const disp = mode === 'preview' ? 'inline' : 'attachment';
      const safeHeaderName = row.name.replace(/["\\\r\n]/g, '_');
      res.setHeader('Content-Disposition', `${disp}; filename="${safeHeaderName}"`);

      // Byte-range streaming for video/audio seek & large downloads
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(parseInt(endStr, 10), row.sizeBytes - 1) : row.sizeBytes - 1;
        if (start <= end && start < row.sizeBytes) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${row.sizeBytes}`);
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(vaultPath, { start, end }).pipe(res);
          return;
        }
      }

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', String(row.sizeBytes));
      fs.createReadStream(vaultPath).pipe(res);
    } catch (err) {
      logSystemError('stream_file', err);
      res.status(500).json({ error: 'Failed to stream file.' });
    }
  });

  // ============================================================================
  // Creator File Management: Rename, Soft-Delete (Trash), Restore, Permanent Delete
  // ============================================================================
  app.patch('/api/folders/:folderId/files/:fileId', (req, res) => {
    const { folderId, fileId } = req.params;
    if (!isValidFolderId(folderId) || !isValidFileId(fileId)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session) {
      res.status(403).json({ error: 'Unlock this folder with its password to rename files.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, safe_name AS name FROM files WHERE id = ? AND folder_id = ? AND deleted_at IS NULL')
      .get(fileId, folderId) as { id: string; name: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const requestedName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const origExt = path.extname(existing.name);
    let nextSafeName = sanitizeFilename(requestedName);
    if (!path.extname(nextSafeName) && origExt) {
      nextSafeName = `${nextSafeName}${origExt}`;
    }

    // Prevent changing into a blocked extension
    const nextExt = path.extname(nextSafeName).toLowerCase();
    if (nextExt !== origExt.toLowerCase()) {
      res.status(400).json({ error: 'Keep the original file extension when renaming.' });
      return;
    }

    const collision = db
      .prepare('SELECT id FROM files WHERE folder_id = ? AND safe_name = ? AND id != ? AND deleted_at IS NULL')
      .get(folderId, nextSafeName, fileId);
    if (collision) {
      res.status(409).json({ error: `Another file named "${nextSafeName}" already exists.` });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE files SET safe_name = ?, updated_at = ? WHERE id = ? AND folder_id = ?').run(
      nextSafeName,
      nowIso,
      fileId,
      folderId
    );

    logAudit(folderId, 'creator', 'file_renamed', `Renamed "${existing.name}" -> "${nextSafeName}"`, getClientIp(req));
    res.json({ id: fileId, name: nextSafeName, updatedAt: nowIso });
  });

  app.delete('/api/folders/:folderId/files/:fileId', (req, res) => {
    const { folderId, fileId } = req.params;
    if (!isValidFolderId(folderId) || !isValidFileId(fileId)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session) {
      res.status(403).json({ error: 'Unlock this folder with its password to delete files.' });
      return;
    }

    const permanent = req.query.permanent === '1';
    const file = db
      .prepare('SELECT id, safe_name AS name, storage_key AS storageKey, deleted_at AS deletedAt FROM files WHERE id = ? AND folder_id = ?')
      .get(fileId, folderId) as { id: string; name: string; storageKey: string; deletedAt: string | null } | undefined;

    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    if (!permanent) {
      if (file.deletedAt) {
        res.json({ deleted: true, softDeleted: true });
        return;
      }
      db.prepare('UPDATE files SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?').run(
        nowIso,
        'creator',
        nowIso,
        fileId
      );
      logAudit(folderId, 'creator', 'file_moved_to_trash', `Moved "${file.name}" to Trash`, getClientIp(req));
      res.json({ deleted: true, softDeleted: true });
      return;
    }

    // Permanent deletion requires the file to have been soft-deleted to Trash first
    if (!file.deletedAt) {
      res.status(400).json({ error: 'Move file to Trash before permanent deletion.' });
      return;
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM files WHERE id = ? AND folder_id = ?').run(fileId, folderId);
      db.exec('COMMIT');
    } catch (txErr) {
      db.exec('ROLLBACK');
      throw txErr;
    }

    try {
      const vaultPath = resolveConfinedPath(VAULT_PATHS.VAULT_DIR, file.storageKey);
      if (fs.existsSync(vaultPath)) fs.unlinkSync(vaultPath);
    } catch (fsErr) {
      logSystemError('permanent_delete_unlink', fsErr);
    }

    logAudit(folderId, 'creator', 'file_permanently_deleted', `Permanently deleted "${file.name}"`, getClientIp(req));
    res.json({ deleted: true, permanent: true });
  });

  app.post('/api/folders/:folderId/files/:fileId/restore', (req, res) => {
    const { folderId, fileId } = req.params;
    if (!isValidFolderId(folderId) || !isValidFileId(fileId)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session) {
      res.status(403).json({ error: 'Unlock this folder with its password to restore files.' });
      return;
    }

    const file = db
      .prepare('SELECT id, safe_name AS name, deleted_at AS deletedAt FROM files WHERE id = ? AND folder_id = ?')
      .get(fileId, folderId) as { id: string; name: string; deletedAt: string | null } | undefined;

    if (!file || !file.deletedAt) {
      res.status(404).json({ error: 'File is not in Trash.' });
      return;
    }

    let restoredName = file.name;
    const collision = db
      .prepare('SELECT id FROM files WHERE folder_id = ? AND safe_name = ? AND deleted_at IS NULL')
      .get(folderId, restoredName);
    if (collision) {
      const ext = path.extname(restoredName);
      const base = restoredName.slice(0, restoredName.length - ext.length);
      restoredName = `${base}_restored_${Date.now().toString().slice(-4)}${ext}`;
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE files SET deleted_at = NULL, deleted_by = NULL, safe_name = ?, updated_at = ? WHERE id = ?').run(
      restoredName,
      nowIso,
      fileId
    );
    logAudit(folderId, 'creator', 'file_restored', `Restored "${restoredName}" from Trash`, getClientIp(req));
    res.json({ restored: true, name: restoredName });
  });

  app.delete('/api/folders/:folderId', (req, res) => {
    const resolved = resolveFolderRowByIdOrSlug(req.params.folderId);
    if (!resolved || resolved.deletedAt) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }
    const folderId = resolved.id;

    const session = verifyFolderSession(req.headers.authorization, folderId);
    if (!session) {
      res.status(403).json({ error: 'Unlock this folder with its password to delete it.' });
      return;
    }

    const files = db
      .prepare('SELECT storage_key AS storageKey FROM files WHERE folder_id = ?')
      .all(folderId) as Array<{ storageKey: string }>;

    const nowIso = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE folders SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso, nowIso, folderId);
      db.prepare('UPDATE files SET deleted_at = COALESCE(deleted_at, ?), deleted_by = COALESCE(deleted_by, ?) WHERE folder_id = ?').run(
        nowIso,
        session.role,
        folderId
      );
      db.exec('COMMIT');
    } catch (txErr) {
      db.exec('ROLLBACK');
      throw txErr;
    }

    for (const fl of files) {
      try {
        const vp = resolveConfinedPath(VAULT_PATHS.VAULT_DIR, fl.storageKey);
        if (fs.existsSync(vp)) fs.unlinkSync(vp);
      } catch {}
    }

    logAudit(folderId, session.role, 'folder_deleted', 'Deleted folder and purged stored files', getClientIp(req));
    res.json({ deleted: true });
  });

  // ============================================================================
  // Public Abuse Reporting
  // ============================================================================
  app.post('/api/folders/:folderId/report', (req, res) => {
    const { folderId } = req.params;
    if (!isValidFolderId(folderId)) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    if (reason.length < 5) {
      res.status(400).json({ error: 'Please provide a brief reason (at least 5 characters).' });
      return;
    }

    const exists = db.prepare('SELECT id FROM folders WHERE id = ? AND deleted_at IS NULL').get(folderId);
    if (!exists) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    db.prepare('INSERT INTO abuse_reports (folder_id, reason, status, created_at) VALUES (?, ?, ?, ?)').run(
      folderId,
      reason,
      'open',
      new Date().toISOString()
    );
    logAudit(folderId, 'visitor', 'abuse_reported', reason, getClientIp(req));
    res.status(201).json({ reported: true });
  });

  // ============================================================================
  // Secure Admin Management Area (Not Linked Publicly in Main Nav)
  // ============================================================================
  app.get('/api/admin/status', (_req, res) => {
    res.json(getAdminAuthStatus());
  });

  app.get('/api/admin/session', (req, res) => {
    const cookies = parseCookies(req);
    const verified = verifyPersistentAdminCookieToken(cookies[ADMIN_COOKIE_NAME]);
    if (!verified.valid) {
      res.json({ authenticated: false, token: null, method: null });
      return;
    }
    const token = issueAdminSession(verified.method);
    res.json({ authenticated: true, token, method: verified.method });
  });

  app.post('/api/admin/claim', async (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const result = await claimFirstRunAdminPasscode(passcode);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    const token = issueAdminSession('passcode');
    setAdminSessionCookie(req, res, 'passcode');
    logAudit(null, 'admin', 'admin_claimed', 'First-run admin passcode claimed', getClientIp(req));
    res.status(201).json({ token, method: 'passcode' });
  });

  app.post('/api/admin/login', async (req, res) => {
    const ip = getClientIp(req);
    const rateKey = `admin:${hashIp(ip)}`;
    const rateCheck = checkRateLimit(rateKey);
    if (!rateCheck.allowed) {
      res.status(429).json({ error: `Too many failed attempts. Wait ${rateCheck.retryAfterSec}s.` });
      return;
    }

    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const valid = await verifyAdminPasscode(passcode);
    if (!valid) {
      const fail = recordFailedAttempt(rateKey);
      logAudit(null, 'admin', 'admin_login_failed', 'Invalid admin passcode attempt', ip);
      res.status(fail.locked ? 429 : 401).json({ error: 'Invalid admin passcode.' });
      return;
    }

    clearRateLimit(rateKey);
    const token = issueAdminSession('passcode');
    setAdminSessionCookie(req, res, 'passcode');
    logAudit(null, 'admin', 'admin_login', 'Admin console session opened', ip);
    res.json({ token, method: 'passcode' });
  });

  app.post('/api/admin/google-login', async (req, res) => {
    if (!verifySameOriginAdminPost(req)) {
      res.status(403).json({ error: 'Cross-origin admin request rejected.' });
      return;
    }
    const ip = getClientIp(req);
    const rateKey = `admin_google:${hashIp(ip)}`;
    const rateCheck = checkRateLimit(rateKey);
    if (!rateCheck.allowed) {
      res.status(429).json({ error: `Too many attempts. Wait ${rateCheck.retryAfterSec}s.` });
      return;
    }

    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken : '';
    const verified = await verifyFirebaseAdminIdToken(idToken);
    if (!verified.valid) {
      recordFailedAttempt(rateKey);
      logAudit(null, 'admin', 'admin_google_login_failed', verified.error || 'Invalid Google admin token', ip);
      res.status(401).json({ error: verified.error || 'Google Admin verification failed.' });
      return;
    }

    clearRateLimit(rateKey);
    const token = issueAdminSession('google');
    setAdminSessionCookie(req, res, 'google');
    logAudit(null, 'admin', 'admin_google_login', `Admin authenticated via Google (${verified.email})`, ip);
    res.json({ token, method: 'google', email: verified.email });
  });

  app.post('/api/admin/logout', (req, res) => {
    clearAdminSessionCookie(req, res);
    res.json({ loggedOut: true });
  });

  app.get('/api/admin/overview', (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const folderStats = db
      .prepare(
        `SELECT
           COUNT(*) AS totalFolders,
           SUM(CASE WHEN deleted_at IS NULL AND is_suspended = 0 THEN 1 ELSE 0 END) AS activeFolders,
           SUM(CASE WHEN is_suspended = 1 THEN 1 ELSE 0 END) AS suspendedFolders
         FROM folders`
      )
      .get() as { totalFolders: number; activeFolders: number; suspendedFolders: number };

    const fileStats = db
      .prepare(
        `SELECT
           COUNT(*) AS totalFiles,
           SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS activeFiles,
           SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trashedFiles,
           COALESCE(SUM(CASE WHEN deleted_at IS NULL THEN size_bytes ELSE 0 END), 0) AS usedBytes
         FROM files`
      )
      .get() as { totalFiles: number; activeFiles: number; trashedFiles: number; usedBytes: number };

    const folders = db
      .prepare(
        `SELECT f.id, COALESCE(f.slug, f.id) AS slug, f.name, f.creator_name AS creatorName,
                f.is_suspended AS isSuspended, f.suspend_reason AS suspendReason,
                f.deleted_at AS deletedAt, f.created_at AS createdAt,
                (SELECT COUNT(*) FROM files fl WHERE fl.folder_id = f.id AND fl.deleted_at IS NULL) AS fileCount,
                (SELECT COALESCE(SUM(fl.size_bytes), 0) FROM files fl WHERE fl.folder_id = f.id AND fl.deleted_at IS NULL) AS usedBytes
         FROM folders f ORDER BY f.created_at DESC LIMIT 200`
      )
      .all();

    const abuseReports = db
      .prepare(
        `SELECT r.id, r.folder_id AS folderId, f.name AS folderName, r.reason, r.status, r.created_at AS createdAt
         FROM abuse_reports r LEFT JOIN folders f ON f.id = r.folder_id
         ORDER BY r.created_at DESC LIMIT 30`
      )
      .all();

    const uploadFailures = db
      .prepare('SELECT id, folder_id AS folderId, filename, reason, size_bytes AS sizeBytes, created_at AS createdAt FROM upload_failures ORDER BY id DESC LIMIT 30')
      .all();

    const systemErrors = db
      .prepare('SELECT id, context, message, created_at AS createdAt FROM system_errors ORDER BY id DESC LIMIT 30')
      .all();

    const auditLogs = db
      .prepare('SELECT id, folder_id AS folderId, actor_role AS actorRole, action, details, created_at AS createdAt FROM audit_logs ORDER BY id DESC LIMIT 40')
      .all();

    res.json({
      metrics: {
        totalFolders: Number(folderStats?.totalFolders || 0),
        activeFolders: Number(folderStats?.activeFolders || 0),
        suspendedFolders: Number(folderStats?.suspendedFolders || 0),
        activeFiles: Number(fileStats?.activeFiles || 0),
        trashedFiles: Number(fileStats?.trashedFiles || 0),
        usedBytes: Number(fileStats?.usedBytes || 0),
        lastBackupAt: getLastBackupTimestamp(),
      },
      folders,
      abuseReports,
      uploadFailures,
      systemErrors,
      auditLogs,
    });
  });

  app.get('/api/admin/folders/:folderId/files', (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const resolved = resolveFolderRowByIdOrSlug(req.params.folderId);
    if (!resolved) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    const files = db
      .prepare(
        `SELECT id, folder_id AS folderId, safe_name AS name, size_bytes AS sizeBytes,
                detected_mime AS mimeType, sha256, SUBSTR(sha256, 1, 12) AS checksumShort,
                deleted_at AS deletedAt, created_at AS createdAt, updated_at AS updatedAt
         FROM files
         WHERE folder_id = ?
         ORDER BY created_at DESC`
      )
      .all(resolved.id);

    res.json({
      folder: {
        id: resolved.id,
        slug: resolved.slug || resolved.id,
        name: resolved.name,
        deletedAt: resolved.deletedAt,
        isSuspended: Boolean(resolved.isSuspended),
      },
      files,
    });
  });

  app.get('/api/admin/folders/:folderId/files/:fileId/sign', (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const { folderId, fileId } = req.params;
    const resolved = resolveFolderRowByIdOrSlug(folderId);
    if (!resolved || !isValidFileId(fileId)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const file = db
      .prepare('SELECT id, safe_name AS name, detected_mime AS mimeType, size_bytes AS sizeBytes FROM files WHERE id = ? AND folder_id = ?')
      .get(fileId, resolved.id) as { id: string; name: string; mimeType: string; sizeBytes: number } | undefined;

    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const mode = req.query.mode === 'preview' ? 'admin_preview' : 'admin_download';
    const { exp, sig } = signDownloadUrlToken(fileId, resolved.id, mode);
    const url = `/api/admin/files/${encodeURIComponent(fileId)}/stream?folderId=${encodeURIComponent(resolved.id)}&mode=${mode}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
    res.json({ url, expiresAt: exp, mimeType: file.mimeType, name: file.name, sizeBytes: file.sizeBytes });
  });

  app.get('/api/admin/files/:fileId/stream', (req, res) => {
    const { fileId } = req.params;
    const folderId = String(req.query.folderId || '');
    const mode = req.query.mode === 'admin_preview' ? 'admin_preview' : 'admin_download';
    const expStr = String(req.query.exp || '');
    const sigStr = String(req.query.sig || '');

    if (!isValidFileId(fileId) || !isValidFolderId(folderId)) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }

    if (!verifyDownloadUrlToken(fileId, folderId, mode, expStr, sigStr)) {
      res.status(403).json({ error: 'Signed admin file URL expired or invalid.' });
      return;
    }

    const row = db
      .prepare('SELECT safe_name AS name, storage_key AS storageKey, detected_mime AS mimeType, size_bytes AS sizeBytes FROM files WHERE id = ? AND folder_id = ?')
      .get(fileId, folderId) as { name: string; storageKey: string; mimeType: string; sizeBytes: number } | undefined;

    if (!row) {
      res.status(404).json({ error: 'File unavailable.' });
      return;
    }

    try {
      const vaultPath = resolveConfinedPath(VAULT_PATHS.VAULT_DIR, row.storageKey);
      if (!fs.existsSync(vaultPath)) {
        res.status(404).json({ error: 'File data missing from storage.' });
        return;
      }

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', row.mimeType || 'application/octet-stream');
      const disp = mode === 'admin_preview' ? 'inline' : 'attachment';
      const safeHeaderName = row.name.replace(/["\\\r\n]/g, '_');
      res.setHeader('Content-Disposition', `${disp}; filename="${safeHeaderName}"`);

      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(parseInt(endStr, 10), row.sizeBytes - 1) : row.sizeBytes - 1;
        if (start <= end && start < row.sizeBytes) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${row.sizeBytes}`);
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(vaultPath, { start, end }).pipe(res);
          return;
        }
      }

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', String(row.sizeBytes));
      fs.createReadStream(vaultPath).pipe(res);
    } catch (err) {
      logSystemError('admin_stream_file', err);
      res.status(500).json({ error: 'Failed to stream file.' });
    }
  });

  app.delete('/api/admin/folders/:folderId/files/:fileId', (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const resolved = resolveFolderRowByIdOrSlug(req.params.folderId);
    const { fileId } = req.params;
    if (!resolved || !isValidFileId(fileId)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const row = db
      .prepare('SELECT id, safe_name AS name, storage_key AS storageKey FROM files WHERE id = ? AND folder_id = ?')
      .get(fileId, resolved.id) as { id: string; name: string; storageKey: string } | undefined;

    if (!row) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    try {
      const vp = resolveConfinedPath(VAULT_PATHS.VAULT_DIR, row.storageKey);
      if (fs.existsSync(vp)) fs.unlinkSync(vp);
    } catch {}

    db.prepare('DELETE FROM files WHERE id = ? AND folder_id = ?').run(fileId, resolved.id);
    logAudit(resolved.id, 'admin', 'admin_file_deleted', `Admin deleted "${row.name}"`, getClientIp(req));
    res.json({ deleted: true });
  });

  app.patch('/api/admin/folders/:folderId', async (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const resolved = resolveFolderRowByIdOrSlug(req.params.folderId);
    if (!resolved) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    try {
      const nextName =
        typeof req.body?.name === 'string' && req.body.name.trim().length > 0
          ? req.body.name.trim()
          : resolved.name;
      if (nextName.length < 2 || nextName.length > 80) {
        res.status(400).json({ error: 'Folder name must be 2 to 80 characters.' });
        return;
      }

      const rawSlug =
        typeof req.body?.slug === 'string' && req.body.slug.trim().length > 0
          ? req.body.slug.trim()
          : resolved.slug || resolved.id;
      const cleanedSlug = slugifyFolderName(rawSlug);
      if (cleanedSlug.length < 2 || cleanedSlug.length > 60) {
        res.status(400).json({ error: 'Folder username/slug must be 2 to 60 valid characters.' });
        return;
      }
      if (RESERVED_ROUTE_SLUGS.has(cleanedSlug.toLowerCase())) {
        res.status(409).json({ error: `"${cleanedSlug}" is a reserved route.` });
        return;
      }
      const slugClash = db
        .prepare('SELECT id FROM folders WHERE id != ? AND LOWER(slug) = LOWER(?)')
        .get(resolved.id, cleanedSlug) as { id: string } | undefined;
      if (slugClash) {
        res.status(409).json({ error: 'Another folder already uses that username/slug.' });
        return;
      }

      const resetAuthorized = req.body?.resetPasswordAuthorized === true;
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      let passwordHashUpdate: string | null = null;
      if (newPassword.length > 0) {
        if (!resetAuthorized) {
          res.status(400).json({ error: 'Explicit admin password reset authorization is required to change an existing password.' });
          return;
        }
        const pwEval = evaluatePasswordStrength(newPassword);
        if (!pwEval.valid) {
          res.status(400).json({ error: pwEval.reason });
          return;
        }
        passwordHashUpdate = await hashSecret(newPassword);
      }

      const nowIso = new Date().toISOString();
      if (passwordHashUpdate) {
        db.prepare('UPDATE folders SET name = ?, slug = ?, password_hash = ?, updated_at = ? WHERE id = ?').run(
          nextName,
          cleanedSlug,
          passwordHashUpdate,
          nowIso,
          resolved.id
        );
      } else {
        db.prepare('UPDATE folders SET name = ?, slug = ?, updated_at = ? WHERE id = ?').run(
          nextName,
          cleanedSlug,
          nowIso,
          resolved.id
        );
      }

      const detailsParts: string[] = [];
      if (nextName !== resolved.name) detailsParts.push(`name="${nextName}"`);
      if (cleanedSlug !== (resolved.slug || resolved.id)) detailsParts.push(`slug="${cleanedSlug}"`);
      if (passwordHashUpdate) detailsParts.push('password reset');

      logAudit(
        resolved.id,
        'admin',
        'admin_folder_updated',
        detailsParts.length > 0 ? detailsParts.join(', ') : 'Admin updated folder details',
        getClientIp(req)
      );

      res.json({
        updated: true,
        folder: {
          id: resolved.id,
          name: nextName,
          slug: cleanedSlug,
        },
      });
    } catch (err) {
      logSystemError('admin_update_folder', err);
      res.status(500).json({ error: 'Could not update folder.' });
    }
  });

  app.delete('/api/admin/folders/:folderId', (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const resolved = resolveFolderRowByIdOrSlug(req.params.folderId);
    if (!resolved) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    const files = db
      .prepare('SELECT storage_key AS storageKey FROM files WHERE folder_id = ?')
      .all(resolved.id) as Array<{ storageKey: string }>;

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM files WHERE folder_id = ?').run(resolved.id);
      db.prepare('DELETE FROM upload_sessions WHERE folder_id = ?').run(resolved.id);
      db.prepare('DELETE FROM abuse_reports WHERE folder_id = ?').run(resolved.id);
      db.prepare('DELETE FROM folders WHERE id = ?').run(resolved.id);
      db.exec('COMMIT');
    } catch (txErr) {
      db.exec('ROLLBACK');
      throw txErr;
    }

    for (const fl of files) {
      try {
        const vp = resolveConfinedPath(VAULT_PATHS.VAULT_DIR, fl.storageKey);
        if (fs.existsSync(vp)) fs.unlinkSync(vp);
      } catch {}
    }

    logAudit(resolved.id, 'admin', 'admin_folder_deleted', `Admin permanently deleted folder "${resolved.name}"`, getClientIp(req));
    res.json({ deleted: true });
  });

  app.post('/api/admin/folders/:folderId/suspend', (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const { folderId } = req.params;
    if (!isValidFolderId(folderId)) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }

    const suspend = req.body?.suspend !== false;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : null;

    db.prepare('UPDATE folders SET is_suspended = ?, suspend_reason = ?, updated_at = ? WHERE id = ?').run(
      suspend ? 1 : 0,
      suspend ? reason || 'Suspended after abuse review.' : null,
      new Date().toISOString(),
      folderId
    );
    logAudit(folderId, 'admin', suspend ? 'folder_suspended' : 'folder_unsuspended', reason || 'Admin moderation update', getClientIp(req));
    res.json({ updated: true, suspended: suspend });
  });

  app.post('/api/admin/reports/:reportId/resolve', (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }
    const reportId = parseInt(req.params.reportId, 10);
    if (!Number.isFinite(reportId)) {
      res.status(400).json({ error: 'Invalid report ID.' });
      return;
    }
    db.prepare("UPDATE abuse_reports SET status = 'resolved' WHERE id = ?").run(reportId);
    res.json({ resolved: true });
  });

  app.post('/api/admin/backup', async (req, res) => {
    if (!verifyAdminSession(req.headers.authorization)) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }
    try {
      const result = await runVaultBackup();
      logAudit(null, 'admin', 'manual_backup', `Created ${result.backupFile}`, getClientIp(req));
      res.json(result);
    } catch (err) {
      logSystemError('manual_backup', err);
      res.status(500).json({ error: 'Backup failed.' });
    }
  });

  // ============================================================================
  // Vite Middleware / Production Static Fallback
  // ============================================================================
  if (!isProduction) {
    app.get('/1-1', (_req, res) => res.redirect('/'));
    app.get('/1-1/*', (req, res) => res.redirect(req.url.replace(/^\/1-1/, '')));
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        host: '0.0.0.0',
        port,
        hmr: false,
      },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      if (req.method !== 'GET' || req.originalUrl.startsWith('/api/')) {
        return next();
      }
      const accept = String(req.headers.accept || '');
      if (req.originalUrl.includes('.') && !accept.includes('text/html')) {
        return next();
      }
      try {
        const rawHtml = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const withSeo = injectRouteSeoMetadata(transformed, req);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(withSeo);
      } catch (err) {
        vite.ssrFixStacktrace?.(err as Error);
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use('/1-1', express.static(distPath, { index: false }));
    app.use(express.static(distPath, { index: false }));
    app.get('*', (req, res) => {
      try {
        const rawHtml = fs.readFileSync(path.resolve(distPath, 'index.html'), 'utf8');
        const withSeo = injectRouteSeoMetadata(rawHtml, req);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(withSeo);
      } catch {
        res.sendFile(path.resolve(distPath, 'index.html'));
      }
    });
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`FT.3hree Cloud Vault & Donation Dashboard running at http://0.0.0.0:${port}`);
  });

  const secondaryPort = process.env.PORT ? parseInt(process.env.PORT, 10) : 0;
  if (secondaryPort && secondaryPort !== port) {
    try {
      app.listen(secondaryPort, '0.0.0.0', () => {
        console.log(`FT.3hree server also running on port ${secondaryPort}`);
      });
    } catch {}
  }

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`Port ${port} in use, retrying connection...`);
    } else {
      console.error('Server error:', err);
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
