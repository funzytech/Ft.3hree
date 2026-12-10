import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  Database,
  HardDrive,
  Lock,
  LogOut,
  RefreshCw,
  Shield,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  AdminOverviewData,
  adminResolveReport,
  adminToggleFolderSuspend,
  adminTriggerBackup,
  claimAdminPasscode,
  fetchAdminOverview,
  fetchAdminStatus,
  formatBytes,
  formatShortDate,
  getAdminSession,
  loginAdminPasscode,
  setAdminSession,
} from '../services/vaultApi';

interface VaultAdminModalProps {
  onClose: () => void;
  onDirectoryChanged: () => void;
}

export const VaultAdminModal: React.FC<VaultAdminModalProps> = ({
  onClose,
  onDirectoryChanged,
}) => {
  const [authMode, setAuthMode] = useState<'env' | 'claimed' | 'unclaimed' | 'loading'>('loading');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [authError, setAuthError] = useState('');
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  const [isAuthed, setIsAuthed] = useState<boolean>(() => Boolean(getAdminSession()));
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'folders' | 'reports' | 'logs'>('overview');
  const [feedback, setFeedback] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const loadStatusAndOverview = useCallback(async () => {
    try {
      const status = await fetchAdminStatus();
      setAuthMode(status.mode);
      if (getAdminSession()) {
        const data = await fetchAdminOverview();
        setOverview(data);
        setIsAuthed(true);
      }
    } catch (err) {
      setIsAuthed(false);
      setAdminSession(null);
      if (err instanceof Error) {
        setAuthError(err.message);
      }
    }
  }, []);

  useEffect(() => {
    loadStatusAndOverview();
  }, [loadStatusAndOverview]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAuthenticating) return;
    setAuthError('');
    setIsAuthenticating(true);
    try {
      if (authMode === 'unclaimed') {
        if (passcode !== confirmPasscode) {
          setAuthError('Passcodes do not match.');
          setIsAuthenticating(false);
          return;
        }
        await claimAdminPasscode(passcode);
        setAuthMode('claimed');
      } else {
        await loginAdminPasscode(passcode);
      }
      setPasscode('');
      setConfirmPasscode('');
      setIsAuthed(true);
      const data = await fetchAdminOverview();
      setOverview(data);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const refreshOverview = async () => {
    setIsBusy(true);
    setFeedback('');
    try {
      const data = await fetchAdminOverview();
      setOverview(data);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not refresh overview.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleBackupNow = async () => {
    setIsBusy(true);
    setFeedback('');
    try {
      const res = await adminTriggerBackup();
      setFeedback(`Backup saved: ${res.backupFile} (${formatShortDate(res.timestamp)})`);
      await refreshOverview();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Backup failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleSuspend = async (folderId: string, currentlySuspended: boolean) => {
    setIsBusy(true);
    setFeedback('');
    try {
      await adminToggleFolderSuspend(
        folderId,
        !currentlySuspended,
        !currentlySuspended ? 'Suspended by administrator after review.' : undefined
      );
      onDirectoryChanged();
      await refreshOverview();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed updating folder status.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleResolveReport = async (reportId: number) => {
    setIsBusy(true);
    try {
      await adminResolveReport(reportId);
      await refreshOverview();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed resolving report.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Vault Administration"
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="liquid-glass-menu relative w-full max-w-[820px] max-h-[92vh] overflow-y-auto rounded-[28px] p-5 sm:p-6 shadow-[0_24px_56px_-12px_rgba(65,45,20,0.42)] flex flex-col gap-4 text-left"
      >
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#a68d6a]/25 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#2c1708] text-[#fffaf2] flex items-center justify-center shrink-0">
              <Shield className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-['Outfit',sans-serif] font-extrabold text-base sm:text-lg text-[#241407] leading-tight">
                Vault Administration
              </h2>
              <p className="text-xs font-medium text-[#6d5138]">
                System health, storage quotas, moderation &amp; SQLite backups
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {isAuthed && (
              <button
                type="button"
                onClick={() => {
                  setAdminSession(null);
                  setIsAuthed(false);
                  setOverview(null);
                }}
                className="py-1.5 px-3 rounded-xl bg-white/80 text-xs font-bold text-[#593e28] inline-flex items-center gap-1 cursor-pointer border border-[#a68d6a]/30"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close admin panel"
              className="h-9 w-9 rounded-full bg-white/75 hover:bg-white text-[#3a2210] border border-white/85 flex items-center justify-center cursor-pointer shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Auth Gate */}
        {!isAuthed && (
          <form
            onSubmit={handleAuthSubmit}
            className="max-w-[400px] w-full mx-auto rounded-2xl bg-white/75 border border-[#a68d6a]/30 p-5 flex flex-col gap-3 my-2"
          >
            <div className="flex items-center gap-2 text-sm font-extrabold text-[#241407]">
              <Lock className="h-4 w-4 text-[#593e28]" />
              <span>
                {authMode === 'unclaimed'
                  ? 'First-Run Admin Setup'
                  : authMode === 'loading'
                  ? 'Checking status...'
                  : 'Admin Passcode Required'}
              </span>
            </div>

            <p className="text-xs font-medium text-[#6d5138]">
              {authMode === 'unclaimed'
                ? 'Set a strong admin passcode once to claim this console (or configure VAULT_ADMIN_PASSCODE in Settings -> Secrets).'
                : 'Enter the administrator passcode to inspect vault health, reports, and backups.'}
            </p>

            <input
              type="password"
              required
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder={authMode === 'unclaimed' ? 'Create strong passcode (8+ chars)' : 'Enter admin passcode'}
              className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#a68d6a]/35 text-sm text-[#241407] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
            />

            {authMode === 'unclaimed' && (
              <input
                type="password"
                required
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Confirm passcode"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#a68d6a]/35 text-sm text-[#241407] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
              />
            )}

            {authError && <p className="text-xs font-semibold text-rose-700">{authError}</p>}

            <button
              type="submit"
              disabled={isAuthenticating || authMode === 'loading'}
              className="w-full py-2.5 px-5 rounded-xl bg-[#2c1708] hover:bg-black text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm cursor-pointer disabled:opacity-50"
            >
              {isAuthenticating
                ? 'Verifying...'
                : authMode === 'unclaimed'
                ? 'Claim Admin Access'
                : 'Unlock Console'}
            </button>
          </form>
        )}

        {/* Authenticated Admin Dashboard */}
        {isAuthed && overview && (
          <div className="flex flex-col gap-4">
            {/* Tabs & Quick Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-white/65 border border-[#a68d6a]/30">
                {(['overview', 'folders', 'reports', 'logs'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize cursor-pointer ${
                      activeTab === tab ? 'bg-[#2c1708] text-[#fffaf2]' : 'text-[#593e28]'
                    }`}
                  >
                    {tab === 'reports'
                      ? `Abuse (${overview.abuseReports.filter((r) => r.status === 'open').length})`
                      : tab}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleBackupNow}
                  className="py-1.5 px-3 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Database className="h-3.5 w-3.5" />
                  Backup DB
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={refreshOverview}
                  aria-label="Refresh metrics"
                  className="p-2 rounded-xl bg-white/80 border border-[#a68d6a]/30 text-[#241407] cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {feedback && (
              <div className="rounded-xl bg-white/85 border border-[#a68d6a]/30 px-3.5 py-2 text-xs font-semibold text-[#241407]">
                {feedback}
              </div>
            )}

            {/* OVERVIEW */}
            {activeTab === 'overview' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-2xl bg-white/75 border border-white/90 p-3.5">
                  <span className="text-[11px] font-bold text-[#6d5138] block">Active Folders</span>
                  <span className="font-['Outfit',sans-serif] font-extrabold text-xl text-[#241407] tabular-nums">
                    {overview.metrics.activeFolders}
                  </span>
                  <span className="text-[11px] text-[#7d644d] block tabular-nums">
                    {overview.metrics.suspendedFolders} suspended
                  </span>
                </div>
                <div className="rounded-2xl bg-white/75 border border-white/90 p-3.5">
                  <span className="text-[11px] font-bold text-[#6d5138] block">Active Files</span>
                  <span className="font-['Outfit',sans-serif] font-extrabold text-xl text-[#241407] tabular-nums">
                    {overview.metrics.activeFiles}
                  </span>
                  <span className="text-[11px] text-[#7d644d] block tabular-nums">
                    {overview.metrics.trashedFiles} in Trash
                  </span>
                </div>
                <div className="rounded-2xl bg-white/75 border border-white/90 p-3.5">
                  <span className="text-[11px] font-bold text-[#6d5138] flex items-center gap-1">
                    <HardDrive className="h-3 w-3" />
                    Storage Used
                  </span>
                  <span className="font-['Outfit',sans-serif] font-extrabold text-xl text-[#241407] tabular-nums">
                    {formatBytes(overview.metrics.usedBytes)}
                  </span>
                  <span className="text-[11px] text-[#7d644d] block">Isolated Vault</span>
                </div>
                <div className="rounded-2xl bg-white/75 border border-white/90 p-3.5">
                  <span className="text-[11px] font-bold text-[#6d5138] block">Last SQLite Backup</span>
                  <span className="font-['Outfit',sans-serif] font-bold text-sm text-[#241407] block mt-1">
                    {overview.metrics.lastBackupAt
                      ? formatShortDate(overview.metrics.lastBackupAt)
                      : 'Pending'}
                  </span>
                  <span className="text-[11px] text-[#7d644d] block">Hourly WAL snapshot</span>
                </div>
              </div>
            )}

            {/* FOLDERS MODERATION */}
            {activeTab === 'folders' && (
              <div className="flex flex-col gap-2 max-h-[340px] overflow-y-auto pr-1">
                {overview.folders.map((f) => (
                  <div
                    key={f.id}
                    className="rounded-2xl bg-white/80 border border-white/95 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[#241407] truncate">
                        {f.name}{' '}
                        {f.deletedAt ? '(Deleted)' : f.isSuspended ? '(Suspended)' : ''}
                      </p>
                      <p className="text-[11px] font-medium text-[#6d5138] tabular-nums">
                        {f.id} · By {f.creatorName} · {f.fileCount} files ({formatBytes(f.usedBytes)})
                      </p>
                    </div>
                    {!f.deletedAt && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToggleSuspend(f.id, Boolean(f.isSuspended))}
                        className={`py-1.5 px-3 rounded-xl text-xs font-bold cursor-pointer shrink-0 ${
                          f.isSuspended
                            ? 'bg-emerald-700 text-white'
                            : 'bg-rose-50 text-rose-800 border border-rose-200'
                        }`}
                      >
                        {f.isSuspended ? 'Unsuspend' : 'Suspend'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* ABUSE REPORTS */}
            {activeTab === 'reports' && (
              <div className="flex flex-col gap-2 max-h-[340px] overflow-y-auto pr-1">
                {overview.abuseReports.length === 0 ? (
                  <p className="text-xs font-semibold text-[#6d5138] py-6 text-center">
                    No abuse reports recorded.
                  </p>
                ) : (
                  overview.abuseReports.map((rep) => (
                    <div
                      key={rep.id}
                      className="rounded-2xl bg-white/80 border border-white/95 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-[#241407] flex items-center gap-1.5">
                          <ShieldAlert className="h-3.5 w-3.5 text-rose-700" />
                          {rep.folderName || rep.folderId} · {rep.status}
                        </p>
                        <p className="text-xs font-medium text-[#593e28] mt-0.5">{rep.reason}</p>
                        <p className="text-[10.5px] text-[#7d644d]">{formatShortDate(rep.createdAt)}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {rep.status === 'open' && (
                          <button
                            type="button"
                            onClick={() => handleResolveReport(rep.id)}
                            className="py-1.5 px-3 rounded-xl bg-white border border-[#a68d6a]/35 text-xs font-bold text-[#241407] cursor-pointer"
                          >
                            Resolve
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleToggleSuspend(rep.folderId, false)}
                          className="py-1.5 px-3 rounded-xl bg-rose-700 text-white text-xs font-bold cursor-pointer"
                        >
                          Suspend Folder
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* FAILURE, SYSTEM ERROR & AUDIT LOGS */}
            {activeTab === 'logs' && (
              <div className="flex flex-col gap-3 max-h-[360px] overflow-y-auto pr-1">
                <div>
                  <h3 className="text-xs font-extrabold text-[#241407] mb-1.5">
                    Upload Failures ({overview.uploadFailures.length})
                  </h3>
                  {overview.uploadFailures.length === 0 ? (
                    <p className="text-[11px] text-[#7d644d]">None recorded.</p>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {overview.uploadFailures.slice(0, 12).map((u) => (
                        <div key={u.id} className="rounded-xl bg-white/75 px-3 py-1.5 text-[11px] text-[#3a2210]">
                          <span className="font-bold">{u.filename || 'unknown'}</span>: {u.reason} ({formatShortDate(u.createdAt)})
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-xs font-extrabold text-[#241407] mb-1.5 flex items-center gap-1">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-700" />
                    System Errors ({overview.systemErrors.length})
                  </h3>
                  {overview.systemErrors.length === 0 ? (
                    <p className="text-[11px] text-[#7d644d]">No server errors logged.</p>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {overview.systemErrors.slice(0, 10).map((e) => (
                        <div key={e.id} className="rounded-xl bg-rose-50/80 px-3 py-1.5 text-[11px] text-rose-900">
                          <span className="font-bold">[{e.context}]</span> {e.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-xs font-extrabold text-[#241407] mb-1.5">Recent Audit Trail</h3>
                  <div className="flex flex-col gap-1">
                    {overview.auditLogs.slice(0, 20).map((a) => (
                      <div key={a.id} className="rounded-xl bg-white/75 px-3 py-1.5 text-[11px] text-[#3a2210] tabular-nums">
                        <span className="font-bold">[{a.actorRole}] {a.action}</span> — {a.details} ({formatShortDate(a.createdAt)})
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
};
