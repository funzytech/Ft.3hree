import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  ImagePlus,
  KeyRound,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  ADMIN_FIREBASE_EMAIL,
  auth,
  db,
  DONATION_SUPPORTERS_COLLECTION,
  handleFirestoreError,
  isFirebaseAdminSignedIn,
  OperationType,
  signInFirebaseAdmin,
  SupporterVerificationStatus,
} from '../firebase';
import {
  adminDeleteFolder,
  adminDeleteVaultFile,
  adminListFolderFiles,
  AdminOverviewData,
  adminResolveReport,
  adminSignFileAccessUrl,
  adminToggleFolderSuspend,
  adminTriggerBackup,
  adminUpdateFolder,
  checkPasswordStrength,
  claimAdminPasscode,
  fetchAdminOverview,
  fetchAdminStatus,
  formatBytes,
  formatShortDate,
  generateMemorableFolderPassword,
  getAdminSession,
  loginAdminPasscode,
  loginAdminWithGoogle,
  logoutAdminSession,
  restoreAdminSession,
  setAdminSession,
  VaultFileItem,
} from '../services/vaultApi';
import { getProductionFolderShareUrl } from '../utils/routing';
import { TopProgressBar } from './TopProgressBar';

interface VaultAdminModalProps {
  onClose: () => void;
  onDirectoryChanged: () => void;
}

interface AdminSupporterDoc {
  id: string;
  donorName: string;
  donorAvatar: string;
  amount: number;
  upiId: string;
  verificationStatus: SupporterVerificationStatus;
  publicConsent: boolean;
  createdAtMs: number;
}

function compressAvatarToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const size = 120;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable.'));
          return;
        }
        const minDim = Math.min(img.width, img.height);
        const sx = Math.max(0, (img.width - minDim) / 2);
        const sy = Math.max(0, (img.height - minDim) / 2);
        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);

        let quality = 0.84;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > 55000 && quality > 0.35) {
          quality -= 0.12;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        if (dataUrl.length > 59000) {
          reject(new Error('Image is still too large after compression. Choose a smaller image.'));
          return;
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export const VaultAdminModal: React.FC<VaultAdminModalProps> = ({
  onClose,
  onDirectoryChanged,
}) => {
  const [authMode, setAuthMode] = useState<'env' | 'claimed' | 'unclaimed' | 'loading'>('loading');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [authError, setAuthError] = useState('');
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  const [isAuthed, setIsAuthed] = useState<boolean>(() => Boolean(getAdminSession()));
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'folders' | 'supporters' | 'reports' | 'logs'>('overview');
  const [feedback, setFeedback] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  // Folder Admin Controls State (Edit vs Explicit Manual Password Reset kept strictly separate)
  const [folderSearch, setFolderSearch] = useState('');
  const [copiedFolderId, setCopiedFolderId] = useState<string | null>(null);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editFolderName, setEditFolderName] = useState('');
  const [editFolderSlug, setEditFolderSlug] = useState('');
  const [resetPwFolderId, setResetPwFolderId] = useState<string | null>(null);
  const [resetPwValue, setResetPwValue] = useState('');
  const [resetPwShow, setResetPwShow] = useState(true);
  const [resetPwConfirmed, setResetPwConfirmed] = useState(false);
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);

  // Admin Folder File Inspector State
  const [inspectedFolderId, setInspectedFolderId] = useState<string | null>(null);
  const [inspectedFiles, setInspectedFiles] = useState<VaultFileItem[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [adminPreview, setAdminPreview] = useState<{ file: VaultFileItem; url: string } | null>(null);

  // Firebase Admin & Supporters Moderation State
  const [fbAdminReady, setFbAdminReady] = useState<boolean>(() => isFirebaseAdminSignedIn());
  const [fbAdminEmail, setFbAdminEmail] = useState<string | null>(() => auth.currentUser?.email || null);
  const [supporters, setSupporters] = useState<AdminSupporterDoc[]>([]);
  const [supporterFilter, setSupporterFilter] = useState<'all' | SupporterVerificationStatus>('all');
  const [loadingSupporters, setLoadingSupporters] = useState(false);
  const [editingSupporterId, setEditingSupporterId] = useState<string | null>(null);
  const [editSupporterName, setEditSupporterName] = useState('');
  const [editSupporterAmount, setEditSupporterAmount] = useState('');
  const [editSupporterAvatar, setEditSupporterAvatar] = useState('');
  const [confirmDeleteSupporterId, setConfirmDeleteSupporterId] = useState<string | null>(null);

  const googleSyncInFlightRef = useRef(false);

  // Silently restore persistent admin session from HttpOnly cookie and/or Firebase Google Admin Auth
  const loadStatusAndOverview = useCallback(async () => {
    try {
      const status = await fetchAdminStatus();
      setAuthMode(status.mode);

      if (!getAdminSession()) {
        await restoreAdminSession();
      }

      if (!getAdminSession() && isFirebaseAdminSignedIn() && auth.currentUser && !googleSyncInFlightRef.current) {
        googleSyncInFlightRef.current = true;
        try {
          const idToken = await auth.currentUser.getIdToken();
          await loginAdminWithGoogle(idToken);
        } catch {
          // Backend might not have Firebase verification available or static host; ignore silently
        } finally {
          googleSyncInFlightRef.current = false;
        }
      }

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

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      const email = user?.email || null;
      const verifiedAdmin = Boolean(
        user &&
          !user.isAnonymous &&
          user.emailVerified === true &&
          (email || '').toLowerCase() === ADMIN_FIREBASE_EMAIL
      );
      setFbAdminEmail(email);
      setFbAdminReady(verifiedAdmin);

      if (verifiedAdmin && user && !getAdminSession() && !googleSyncInFlightRef.current) {
        googleSyncInFlightRef.current = true;
        try {
          const idToken = await user.getIdToken();
          await loginAdminWithGoogle(idToken);
          const data = await fetchAdminOverview();
          setOverview(data);
          setIsAuthed(true);
          setAuthError('');
        } catch {
          // Non-fatal: passcode unlock remains available
        } finally {
          googleSyncInFlightRef.current = false;
        }
      }
    });
    return () => unsub();
  }, []);

  // Real-time Firestore Supporters Subscription for Admin Console
  useEffect(() => {
    if (!isAuthed || activeTab !== 'supporters') return;
    setLoadingSupporters(true);

    const q = fbAdminReady
      ? query(collection(db, DONATION_SUPPORTERS_COLLECTION), limit(150))
      : query(
          collection(db, DONATION_SUPPORTERS_COLLECTION),
          where('verificationStatus', '==', 'verified'),
          where('publicConsent', '==', true),
          limit(50)
        );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: AdminSupporterDoc[] = [];
        snap.forEach((d) => {
          const data = d.data();
          const createdAtRaw = data?.createdAt;
          const createdAtMs =
            createdAtRaw && typeof createdAtRaw.toMillis === 'function'
              ? createdAtRaw.toMillis()
              : createdAtRaw && typeof createdAtRaw.seconds === 'number'
              ? createdAtRaw.seconds * 1000
              : 0;
          const rawStatus = data?.verificationStatus;
          const verificationStatus: SupporterVerificationStatus =
            rawStatus === 'verified' || rawStatus === 'rejected' || rawStatus === 'suspended'
              ? rawStatus
              : 'pending_verification';

          rows.push({
            id: d.id,
            donorName: typeof data?.donorName === 'string' ? data.donorName : 'Supporter',
            donorAvatar: typeof data?.donorAvatar === 'string' ? data.donorAvatar : '',
            amount: typeof data?.amount === 'number' ? data.amount : 0,
            upiId: typeof data?.upiId === 'string' ? data.upiId : '',
            verificationStatus,
            publicConsent: data?.publicConsent !== false,
            createdAtMs,
          });
        });
        rows.sort((a, b) => {
          const aPending = a.verificationStatus === 'pending_verification' ? 1 : 0;
          const bPending = b.verificationStatus === 'pending_verification' ? 1 : 0;
          if (aPending !== bPending) return bPending - aPending;
          return b.createdAtMs - a.createdAtMs;
        });
        setSupporters(rows);
        setLoadingSupporters(false);
      },
      (error) => {
        setLoadingSupporters(false);
        try {
          handleFirestoreError(error, OperationType.LIST, DONATION_SUPPORTERS_COLLECTION);
        } catch {}
      }
    );

    return () => unsub();
  }, [isAuthed, activeTab, fbAdminReady]);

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

  const handleInspectFiles = async (folderId: string) => {
    if (inspectedFolderId === folderId) {
      setInspectedFolderId(null);
      setInspectedFiles([]);
      return;
    }
    setInspectedFolderId(folderId);
    setLoadingFiles(true);
    setFeedback('');
    try {
      const data = await adminListFolderFiles(folderId);
      setInspectedFiles(data.files || []);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not load folder files.');
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleAdminPreviewFile = async (folderId: string, file: VaultFileItem) => {
    setIsBusy(true);
    setFeedback('');
    try {
      const signed = await adminSignFileAccessUrl(folderId, file.id, 'preview');
      setAdminPreview({ file, url: signed.url });
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to preview file.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleAdminDownloadFile = async (folderId: string, file: VaultFileItem) => {
    setIsBusy(true);
    setFeedback('');
    try {
      const signed = await adminSignFileAccessUrl(folderId, file.id, 'download');
      const a = document.createElement('a');
      a.href = signed.url;
      a.download = signed.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to download file.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleAdminDeleteFile = async (folderId: string, fileId: string) => {
    setIsBusy(true);
    setFeedback('');
    try {
      await adminDeleteVaultFile(folderId, fileId);
      const data = await adminListFolderFiles(folderId);
      setInspectedFiles(data.files || []);
      await refreshOverview();
      setFeedback('File deleted by admin.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not delete file.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSaveFolderEdits = async (folderId: string) => {
    setIsBusy(true);
    setFeedback('');
    try {
      await adminUpdateFolder(folderId, {
        name: editFolderName.trim(),
        slug: editFolderSlug.trim(),
      });
      setEditingFolderId(null);
      onDirectoryChanged();
      await refreshOverview();
      setFeedback('Folder name and link slug updated (password preserved untouched).');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to update folder.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleAuthorizedPasswordReset = async (folderId: string) => {
    const cleanPw = resetPwValue.trim();
    if (!cleanPw) {
      setFeedback('Enter or generate a new password first.');
      return;
    }
    if (!checkPasswordStrength(cleanPw).valid) {
      setFeedback('New password must be at least 6 characters with uppercase, lowercase, number or symbol.');
      return;
    }
    if (!resetPwConfirmed) {
      setFeedback('Confirm manual password reset before applying.');
      return;
    }

    setIsBusy(true);
    setFeedback('');
    try {
      await adminUpdateFolder(folderId, {
        newPassword: cleanPw,
        resetPasswordAuthorized: true,
      });
      setResetPwFolderId(null);
      setResetPwValue('');
      setResetPwConfirmed(false);
      onDirectoryChanged();
      await refreshOverview();
      setFeedback('Manual password reset applied and saved.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to reset folder password.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteFolderPermanent = async (folderId: string) => {
    setIsBusy(true);
    setFeedback('');
    try {
      await adminDeleteFolder(folderId);
      setConfirmDeleteFolderId(null);
      if (inspectedFolderId === folderId) {
        setInspectedFolderId(null);
        setInspectedFiles([]);
      }
      onDirectoryChanged();
      await refreshOverview();
      setFeedback('Folder and its stored files deleted permanently.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not delete folder.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleGoogleAdminSignIn = async () => {
    setIsBusy(true);
    setIsAuthenticating(true);
    setFeedback('');
    setAuthError('');
    try {
      const res = await signInFirebaseAdmin();
      setFbAdminReady(true);
      setFbAdminEmail(res.email);
      if (auth.currentUser) {
        try {
          const idToken = await auth.currentUser.getIdToken();
          await loginAdminWithGoogle(idToken);
          setIsAuthed(true);
          const data = await fetchAdminOverview();
          setOverview(data);
        } catch {
          // If already authenticated via passcode, keep session intact
        }
      }
      setFeedback(`Connected Google Admin (${res.email}) with persistent session.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Admin sign-in cancelled or denied.';
      setFeedback(msg);
      setAuthError(msg);
    } finally {
      setIsBusy(false);
      setIsAuthenticating(false);
    }
  };

  const handleSaveSupporterEdit = async (item: AdminSupporterDoc) => {
    if (!fbAdminReady) {
      setFeedback(`Sign in with Google (${ADMIN_FIREBASE_EMAIL}) first to edit supporter records.`);
      return;
    }
    const cleanName = editSupporterName.trim().slice(0, 60);
    if (!cleanName) {
      setFeedback('Supporter name is required.');
      return;
    }
    const parsedAmt = Math.max(0, Math.min(10000000, Number(editSupporterAmount) || 0));

    setIsBusy(true);
    setFeedback('');
    try {
      await updateDoc(doc(db, DONATION_SUPPORTERS_COLLECTION, item.id), {
        donorName: cleanName,
        amount: parsedAmt,
        donorAvatar: editSupporterAvatar || item.donorAvatar,
      });
      setEditingSupporterId(null);
      setFeedback('Supporter details updated in real-time.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not update supporter.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSetSupporterStatus = async (
    item: AdminSupporterDoc,
    nextStatus: SupporterVerificationStatus
  ) => {
    if (!fbAdminReady) {
      setFeedback(`Sign in with Google (${ADMIN_FIREBASE_EMAIL}) first to review supporters.`);
      return;
    }
    setIsBusy(true);
    setFeedback('');
    try {
      await updateDoc(doc(db, DONATION_SUPPORTERS_COLLECTION, item.id), {
        verificationStatus: nextStatus,
        publicConsent: nextStatus === 'verified',
      });
      const labelMap: Record<SupporterVerificationStatus, string> = {
        verified: 'Approved & Live on Homepage',
        rejected: 'Rejected',
        suspended: 'Suspended',
        pending_verification: 'Pending Review',
      };
      setFeedback(`${item.donorName}: marked as ${labelMap[nextStatus]}.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not update supporter status.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteSupporter = async (supporterId: string) => {
    if (!fbAdminReady) {
      setFeedback(`Sign in with Google (${ADMIN_FIREBASE_EMAIL}) first to delete supporters.`);
      return;
    }
    try {
      await deleteDoc(doc(db, DONATION_SUPPORTERS_COLLECTION, supporterId));
      setConfirmDeleteSupporterId(null);
      setFeedback('Supporter entry deleted.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not delete supporter.');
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

  const filteredFolders = useMemo(() => {
    if (!overview) return [];
    const q = folderSearch.trim().toLowerCase();
    if (!q) return overview.folders;
    return overview.folders.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.slug.toLowerCase().includes(q) ||
        f.id.toLowerCase().includes(q)
    );
  }, [overview, folderSearch]);

  const supporterCounts = useMemo(() => {
    return {
      all: supporters.length,
      pending_verification: supporters.filter((s) => s.verificationStatus === 'pending_verification').length,
      verified: supporters.filter((s) => s.verificationStatus === 'verified').length,
      rejected: supporters.filter((s) => s.verificationStatus === 'rejected').length,
      suspended: supporters.filter((s) => s.verificationStatus === 'suspended').length,
    };
  }, [supporters]);

  const filteredSupporters = useMemo(() => {
    if (supporterFilter === 'all') return supporters;
    return supporters.filter((s) => s.verificationStatus === supporterFilter);
  }, [supporters, supporterFilter]);

  const handleSignOut = async () => {
    await logoutAdminSession();
    await signOut(auth).catch(() => {});
    setFbAdminReady(false);
    setFbAdminEmail(null);
    setIsAuthed(false);
    setOverview(null);
    setSupporters([]);
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Admin Panel"
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="liquid-glass-menu relative w-full max-w-[860px] max-h-[92vh] overflow-y-auto overflow-x-hidden rounded-[28px] p-5 sm:p-6 shadow-[0_24px_56px_-12px_rgba(65,45,20,0.42)] flex flex-col gap-4 text-left"
      >
        <TopProgressBar
          active={isAuthenticating || isBusy || loadingFiles || loadingSupporters || authMode === 'loading'}
        />
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#a68d6a]/25 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#2c1708] text-[#fffaf2] flex items-center justify-center shrink-0">
              <Shield className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-['Outfit',sans-serif] font-extrabold text-base sm:text-lg text-[#241407] leading-tight">
                Admin Control Panel
              </h2>
              <p className="text-xs font-medium text-[#6d5138]">
                Manage folders, approve supporter applications, inspect files &amp; audit activity
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {isAuthed && (
              <button
                type="button"
                onClick={handleSignOut}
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
                ? 'Set your administrator passcode once to claim this console (or set VAULT_ADMIN_PASSCODE in Settings -> Secrets).'
                : 'Enter the administrator passcode to manage all folders, files, and supporters.'}
            </p>

            <div className="relative">
              <input
                type={showPasscode ? 'text' : 'password'}
                required
                autoFocus
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder={authMode === 'unclaimed' ? 'Create admin passcode (8+ chars)' : 'Enter admin passcode'}
                className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-white border border-[#a68d6a]/35 text-sm text-[#241407] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
              />
              <button
                type="button"
                onClick={() => setShowPasscode((v) => !v)}
                aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 flex items-center justify-center text-[#6d5138] cursor-pointer"
              >
                {showPasscode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            {authMode === 'unclaimed' && (
              <input
                type={showPasscode ? 'text' : 'password'}
                required
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Confirm admin passcode"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#a68d6a]/35 text-sm text-[#241407] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
              />
            )}

            {authError && <p className="text-xs font-semibold text-rose-700">{authError}</p>}

            <button
              type="submit"
              disabled={isAuthenticating || authMode === 'loading'}
              className="w-full py-2.5 px-5 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm cursor-pointer disabled:opacity-50"
            >
              {isAuthenticating
                ? 'Verifying...'
                : authMode === 'unclaimed'
                ? 'Claim Admin Access'
                : 'Unlock Console'}
            </button>

            <div className="flex items-center gap-2 my-0.5">
              <div className="h-px flex-1 bg-[#a68d6a]/30" />
              <span className="text-[10.5px] font-bold text-[#7d644d]">OR</span>
              <div className="h-px flex-1 bg-[#a68d6a]/30" />
            </div>

            <button
              type="button"
              disabled={isAuthenticating || isBusy}
              onClick={handleGoogleAdminSignIn}
              className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-[#faf4ea] border border-[#a68d6a]/40 text-[#241407] font-['Outfit',sans-serif] font-bold text-xs cursor-pointer disabled:opacity-50"
            >
              Continue with Google Admin
            </button>
          </form>
        )}

        {/* Authenticated Admin Dashboard */}
        {isAuthed && overview && (
          <div className="flex flex-col gap-4">
            {/* Tabs & Quick Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-white/65 border border-[#a68d6a]/30">
                {(['overview', 'folders', 'supporters', 'reports', 'logs'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize cursor-pointer ${
                      activeTab === tab ? 'bg-[#2c1708] text-[#fffaf2]' : 'text-[#593e28]'
                    }`}
                  >
                    {tab === 'folders'
                      ? `Folders (${overview.folders.length})`
                      : tab === 'reports'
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
                  className="p-2 rounded-xl bg-white/80 border border-[#a68d6a]/30 text-[#241407] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {feedback && (
              <div className="rounded-xl bg-white/90 border border-[#a68d6a]/35 px-3.5 py-2 text-xs font-semibold text-[#241407] flex items-center justify-between gap-2">
                <span>{feedback}</span>
                <button
                  type="button"
                  onClick={() => setFeedback('')}
                  className="text-[#6d5138] hover:text-[#241407] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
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

            {/* FOLDERS FULL MANAGEMENT */}
            {activeTab === 'folders' && (
              <div className="flex flex-col gap-3">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-[#7d644d] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={folderSearch}
                    onChange={(e) => setFolderSearch(e.target.value)}
                    placeholder="Filter folders by username, slug, or ID..."
                    className="w-full pl-8 pr-3 py-2 rounded-xl bg-white/85 border border-[#a68d6a]/30 text-xs font-semibold text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
                  />
                </div>

                <div className="flex flex-col gap-2.5 max-h-[410px] overflow-y-auto overscroll-contain pr-1">
                  {filteredFolders.length === 0 ? (
                    <p className="text-xs font-semibold text-[#6d5138] py-8 text-center">
                      No matching folders found.
                    </p>
                  ) : (
                    filteredFolders.map((f) => {
                      const folderLink = getProductionFolderShareUrl(f.slug || f.id);
                      const isEditing = editingFolderId === f.id;
                      const isResettingPw = resetPwFolderId === f.id;
                      const isInspecting = inspectedFolderId === f.id;

                      return (
                        <div
                          key={f.id}
                          className="rounded-2xl bg-white/82 border border-white/95 p-3.5 flex flex-col gap-2.5"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="text-sm font-extrabold text-[#241407] truncate">
                                  {f.name}
                                </p>
                                <span className="px-2 py-0.5 rounded-md bg-[#faf4ea] border border-[#a68d6a]/30 font-mono text-[10.5px] font-bold text-[#593e28]">
                                  /{f.slug || f.id}
                                </span>
                                {f.deletedAt && (
                                  <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[10px] font-bold">
                                    Deleted
                                  </span>
                                )}
                                {Boolean(f.isSuspended) && !f.deletedAt && (
                                  <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[10px] font-bold">
                                    Suspended
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] font-medium text-[#6d5138] tabular-nums mt-0.5">
                                {f.fileCount} {f.fileCount === 1 ? 'file' : 'files'} · {formatBytes(f.usedBytes)} · Created {formatShortDate(f.createdAt)}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(folderLink).catch(() => {});
                                  setCopiedFolderId(f.id);
                                  setTimeout(() => setCopiedFolderId(null), 1600);
                                }}
                                className="py-1.5 px-2.5 rounded-xl bg-white hover:bg-[#f7efe1] border border-[#a68d6a]/30 text-xs font-bold text-[#241407] inline-flex items-center gap-1 cursor-pointer"
                              >
                                {copiedFolderId === f.id ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-700" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                                <span>{copiedFolderId === f.id ? 'Copied' : 'Link'}</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleInspectFiles(f.id)}
                                className={`py-1.5 px-2.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                                  isInspecting
                                    ? 'bg-[#2c1708] text-[#fffaf2] border-[#2c1708]'
                                    : 'bg-white hover:bg-[#f7efe1] border-[#a68d6a]/30 text-[#241407]'
                                }`}
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                                <span>Files</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingFolderId(null);
                                  } else {
                                    setEditingFolderId(f.id);
                                    setResetPwFolderId(null);
                                    setEditFolderName(f.name);
                                    setEditFolderSlug(f.slug || f.id);
                                  }
                                }}
                                className={`py-1.5 px-2.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                                  isEditing
                                    ? 'bg-[#2c1708] text-[#fffaf2] border-[#2c1708]'
                                    : 'bg-white hover:bg-[#f7efe1] border-[#a68d6a]/30 text-[#241407]'
                                }`}
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  if (isResettingPw) {
                                    setResetPwFolderId(null);
                                  } else {
                                    setResetPwFolderId(f.id);
                                    setEditingFolderId(null);
                                    setResetPwValue('');
                                    setResetPwConfirmed(false);
                                  }
                                }}
                                className={`py-1.5 px-2.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                                  isResettingPw
                                    ? 'bg-[#2c1708] text-[#fffaf2] border-[#2c1708]'
                                    : 'bg-white hover:bg-[#f7efe1] border-[#a68d6a]/30 text-[#593e28]'
                                }`}
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                <span>Reset PW</span>
                              </button>

                              {!f.deletedAt && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleToggleSuspend(f.id, Boolean(f.isSuspended))}
                                  className={`py-1.5 px-2.5 rounded-xl text-xs font-bold cursor-pointer ${
                                    f.isSuspended
                                      ? 'bg-emerald-700 text-white'
                                      : 'bg-amber-50 text-amber-900 border border-amber-200'
                                  }`}
                                >
                                  {f.isSuspended ? 'Unsuspend' : 'Suspend'}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => setConfirmDeleteFolderId(f.id)}
                                title="Delete Folder Permanently"
                                aria-label={`Delete ${f.name}`}
                                className="p-1.5 rounded-xl bg-white hover:bg-rose-50 border border-[#a68d6a]/30 text-rose-700 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* Delete Confirmation */}
                          {confirmDeleteFolderId === f.id && (
                            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                              <span className="font-bold text-rose-900">
                                Permanently delete "{f.name}" and all {f.fileCount} files?
                              </span>
                              <div className="flex gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteFolderId(null)}
                                  className="py-1 px-2.5 rounded-lg bg-white text-[#3a2210] font-bold cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDeleteFolderPermanent(f.id)}
                                  className="py-1 px-2.5 rounded-lg bg-rose-700 text-white font-bold cursor-pointer"
                                >
                                  Confirm Delete
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Inline Admin Edit (Name & Slug ONLY — never touches password) */}
                          {isEditing && (
                            <div className="rounded-xl bg-[#faf4ea] border border-[#a68d6a]/35 p-3 flex flex-col gap-2.5">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                  <label className="block text-[10.5px] font-bold text-[#593e28] mb-1">
                                    Display Name
                                  </label>
                                  <input
                                    type="text"
                                    value={editFolderName}
                                    onChange={(e) => setEditFolderName(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#a68d6a]/35 text-xs font-bold text-[#241407]"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10.5px] font-bold text-[#593e28] mb-1">
                                    Username / Permanent Link Slug
                                  </label>
                                  <input
                                    type="text"
                                    value={editFolderSlug}
                                    onChange={(e) => setEditFolderSlug(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#a68d6a]/35 text-xs font-mono font-bold text-[#241407]"
                                  />
                                </div>
                              </div>

                              <p className="text-[11px] font-medium text-[#6d5138]">
                                Existing folder password remains permanently locked and unchanged.
                              </p>

                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingFolderId(null)}
                                  className="py-1.5 px-3 rounded-lg bg-white border border-[#a68d6a]/30 text-xs font-bold text-[#593e28] cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSaveFolderEdits(f.id)}
                                  className="py-1.5 px-3.5 rounded-lg bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer disabled:opacity-50"
                                >
                                  Save Folder Info
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Separate Authorized Manual Password Reset Panel */}
                          {isResettingPw && (
                            <div className="rounded-xl bg-amber-50/75 border border-amber-300/80 p-3 flex flex-col gap-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-extrabold text-[#241407] inline-flex items-center gap-1.5">
                                  <KeyRound className="h-3.5 w-3.5 text-amber-800" />
                                  Explicit Manual Password Reset
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setResetPwValue(
                                      generateMemorableFolderPassword(f.slug || f.name, resetPwValue)
                                    )
                                  }
                                  className="text-[11px] font-bold text-[#2c1708] hover:underline cursor-pointer"
                                >
                                  Generate Memorable Password
                                </button>
                              </div>

                              <p className="text-[11px] font-medium text-[#593e28]">
                                Folder passwords never regenerate automatically. Only apply a manual reset if explicitly requested.
                              </p>

                              <div className="relative">
                                <input
                                  type={resetPwShow ? 'text' : 'password'}
                                  value={resetPwValue}
                                  onChange={(e) => setResetPwValue(e.target.value)}
                                  placeholder="Enter new password (e.g. Shiv@27)"
                                  className="w-full pl-2.5 pr-9 py-1.5 rounded-lg bg-white border border-[#a68d6a]/40 text-xs font-mono text-[#241407]"
                                />
                                <button
                                  type="button"
                                  onClick={() => setResetPwShow((s) => !s)}
                                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[#6d5138] cursor-pointer"
                                >
                                  {resetPwShow ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                </button>
                              </div>

                              <label className="flex items-center gap-2 text-[11px] font-semibold text-[#3a2210] cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={resetPwConfirmed}
                                  onChange={(e) => setResetPwConfirmed(e.target.checked)}
                                  className="h-3.5 w-3.5 rounded accent-[#2c1708]"
                                />
                                <span>I authorize overwriting this folder&apos;s locked password</span>
                              </label>

                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResetPwFolderId(null);
                                    setResetPwConfirmed(false);
                                  }}
                                  className="py-1.5 px-3 rounded-lg bg-white border border-[#a68d6a]/30 text-xs font-bold text-[#593e28] cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || !resetPwConfirmed || !resetPwValue.trim()}
                                  onClick={() => handleAuthorizedPasswordReset(f.id)}
                                  className="py-1.5 px-3.5 rounded-lg bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer disabled:opacity-50"
                                >
                                  Apply Manual Reset
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Admin Folder Files Inspector */}
                          {isInspecting && (
                            <div className="rounded-xl bg-[#faf4ea] border border-[#a68d6a]/35 p-3 flex flex-col gap-2">
                              <div className="flex items-center justify-between text-xs font-bold text-[#241407]">
                                <span>Files inside "{f.name}" ({inspectedFiles.length})</span>
                                <button
                                  type="button"
                                  onClick={() => setInspectedFolderId(null)}
                                  className="text-[#6d5138] hover:text-[#241407] cursor-pointer"
                                >
                                  Close
                                </button>
                              </div>
                              {loadingFiles ? (
                                <p className="text-xs text-[#6d5138] py-2">Loading files...</p>
                              ) : inspectedFiles.length === 0 ? (
                                <p className="text-xs text-[#6d5138] py-2">No files uploaded in this folder yet.</p>
                              ) : (
                                <div className="flex flex-col gap-1.5 max-h-[210px] overflow-y-auto pr-1">
                                  {inspectedFiles.map((fl) => (
                                    <div
                                      key={fl.id}
                                      className="rounded-xl bg-white border border-[#a68d6a]/25 px-3 py-2 flex items-center justify-between gap-2"
                                    >
                                      <div className="min-w-0 flex-1">
                                        <p className="text-xs font-bold text-[#241407] truncate">
                                          {fl.name} {fl.deletedAt ? '(Deleted)' : ''}
                                        </p>
                                        <p className="text-[10.5px] text-[#6d5138] tabular-nums">
                                          {formatBytes(fl.sizeBytes)} · {fl.mimeType}
                                        </p>
                                      </div>
                                      <div className="flex items-center gap-1 shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => handleAdminPreviewFile(f.id, fl)}
                                          className="p-1.5 rounded-lg bg-[#faf4ea] hover:bg-[#f2e5cf] text-[#241407] cursor-pointer"
                                          title="Preview"
                                        >
                                          <Eye className="h-3.5 w-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleAdminDownloadFile(f.id, fl)}
                                          className="p-1.5 rounded-lg bg-[#2c1708] text-[#fffaf2] cursor-pointer"
                                          title="Download"
                                        >
                                          <Download className="h-3.5 w-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleAdminDeleteFile(f.id, fl.id)}
                                          className="p-1.5 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 cursor-pointer"
                                          title="Delete File"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* SUPPORTERS MODERATION (Firebase Firestore) */}
            {activeTab === 'supporters' && (
              <div className="flex flex-col gap-3">
                <div className="rounded-2xl bg-white/80 border border-[#a68d6a]/30 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <Users className="h-4 w-4 text-[#593e28] shrink-0" />
                    <div>
                      <p className="font-bold text-[#241407]">
                        {fbAdminReady
                          ? `Firebase Admin Connected (${fbAdminEmail})`
                          : 'Connect Google Admin to Review Pending Applications'}
                      </p>
                      <p className="text-[11px] text-[#6d5138]">
                        {fbAdminReady
                          ? 'Submissions stay hidden from the homepage until you explicitly Approve them.'
                          : `Firestore requires verified Google Sign-In (${ADMIN_FIREBASE_EMAIL}) to approve, reject, edit, or suspend applications.`}
                      </p>
                    </div>
                  </div>
                  {!fbAdminReady && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={handleGoogleAdminSignIn}
                      className="py-1.5 px-3.5 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] text-xs font-bold cursor-pointer shrink-0"
                    >
                      Sign In Google Admin
                    </button>
                  )}
                </div>

                {/* Status Filter Bar */}
                <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-white/65 border border-[#a68d6a]/30 self-start">
                  {(
                    [
                      { key: 'all', label: `All (${supporterCounts.all})` },
                      { key: 'pending_verification', label: `Pending (${supporterCounts.pending_verification})` },
                      { key: 'verified', label: `Approved (${supporterCounts.verified})` },
                      { key: 'rejected', label: `Rejected (${supporterCounts.rejected})` },
                      { key: 'suspended', label: `Suspended (${supporterCounts.suspended})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setSupporterFilter(f.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                        supporterFilter === f.key ? 'bg-[#2c1708] text-[#fffaf2]' : 'text-[#593e28]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {loadingSupporters ? (
                  <div className="py-8 flex flex-col items-center gap-2 text-xs font-semibold text-[#6d5138]">
                    <div className="w-40 h-[3px] rounded-full overflow-hidden bg-[#a68d6a]/25">
                      <div className="yt-top-loader-bar h-full w-full" />
                    </div>
                    <span>Loading supporter applications...</span>
                  </div>
                ) : filteredSupporters.length === 0 ? (
                  <p className="text-xs font-semibold text-[#6d5138] py-8 text-center">
                    No supporter records found for this filter.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2 max-h-[380px] overflow-y-auto overscroll-contain pr-1">
                    {filteredSupporters.map((item) => {
                      const isEditing = editingSupporterId === item.id;
                      const statusStyle =
                        item.verificationStatus === 'verified'
                          ? 'bg-emerald-100 text-emerald-800'
                          : item.verificationStatus === 'rejected'
                          ? 'bg-rose-100 text-rose-800'
                          : item.verificationStatus === 'suspended'
                          ? 'bg-stone-200 text-stone-800'
                          : 'bg-amber-100 text-amber-900';
                      const statusLabel =
                        item.verificationStatus === 'verified'
                          ? 'Approved · Live'
                          : item.verificationStatus === 'rejected'
                          ? 'Rejected'
                          : item.verificationStatus === 'suspended'
                          ? 'Suspended'
                          : 'Pending Review';

                      return (
                        <div
                          key={item.id}
                          className="rounded-2xl bg-white/85 border border-white/95 p-3 flex flex-col gap-2.5"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <img
                                src={item.donorAvatar}
                                alt={item.donorName}
                                className="h-10 w-10 rounded-full object-cover bg-[#f4ead9] border border-[#a68d6a]/30 shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="text-sm font-extrabold text-[#241407] truncate">
                                    {item.donorName}
                                  </p>
                                  <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${statusStyle}`}>
                                    {statusLabel}
                                  </span>
                                </div>
                                <p className="text-[11px] font-medium text-[#6d5138] tabular-nums">
                                  {item.amount > 0 ? `₹${item.amount.toLocaleString('en-IN')}` : 'Open Donation'} ·{' '}
                                  {item.createdAtMs ? formatShortDate(new Date(item.createdAtMs).toISOString()) : ''}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              {item.verificationStatus !== 'verified' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSetSupporterStatus(item, 'verified')}
                                  className="py-1.5 px-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  <span>Approve</span>
                                </button>
                              )}

                              {item.verificationStatus === 'pending_verification' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSetSupporterStatus(item, 'rejected')}
                                  className="py-1.5 px-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                  <span>Reject</span>
                                </button>
                              )}

                              {item.verificationStatus === 'verified' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSetSupporterStatus(item, 'suspended')}
                                  className="py-1.5 px-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  <span>Suspend</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingSupporterId(null);
                                  } else {
                                    setEditingSupporterId(item.id);
                                    setEditSupporterName(item.donorName);
                                    setEditSupporterAmount(String(item.amount || 0));
                                    setEditSupporterAvatar(item.donorAvatar);
                                  }
                                }}
                                className="py-1.5 px-2.5 rounded-xl bg-white hover:bg-[#f7efe1] border border-[#a68d6a]/30 text-xs font-bold text-[#241407] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => setConfirmDeleteSupporterId(item.id)}
                                className="p-1.5 rounded-xl bg-white hover:bg-rose-50 border border-[#a68d6a]/30 text-rose-700 cursor-pointer"
                                title="Delete Supporter"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {confirmDeleteSupporterId === item.id && (
                            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                              <span className="font-bold text-rose-900">
                                Delete supporter "{item.donorName}" permanently?
                              </span>
                              <div className="flex gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSupporterId(null)}
                                  className="py-1 px-2.5 rounded-lg bg-white text-[#3a2210] font-bold cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSupporter(item.id)}
                                  className="py-1 px-2.5 rounded-lg bg-rose-700 text-white font-bold cursor-pointer"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          )}

                          {isEditing && (
                            <div className="rounded-xl bg-[#faf4ea] border border-[#a68d6a]/35 p-3 flex flex-col gap-2.5">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                  <label className="block text-[10.5px] font-bold text-[#593e28] mb-1">
                                    Supporter Name
                                  </label>
                                  <input
                                    type="text"
                                    maxLength={60}
                                    value={editSupporterName}
                                    onChange={(e) => setEditSupporterName(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#a68d6a]/35 text-xs font-bold text-[#241407]"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10.5px] font-bold text-[#593e28] mb-1">
                                    Amount (₹)
                                  </label>
                                  <input
                                    type="number"
                                    min={0}
                                    max={10000000}
                                    value={editSupporterAmount}
                                    onChange={(e) => setEditSupporterAmount(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#a68d6a]/35 text-xs font-bold text-[#241407] tabular-nums"
                                  />
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2">
                                <label className="inline-flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-white border border-[#a68d6a]/35 text-xs font-bold text-[#241407] cursor-pointer">
                                  <ImagePlus className="h-3.5 w-3.5" />
                                  <span>Replace Photo</span>
                                  <input
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp"
                                    className="hidden"
                                    onChange={async (e) => {
                                      const f = e.target.files?.[0];
                                      if (!f) return;
                                      try {
                                        const compressed = await compressAvatarToDataUrl(f);
                                        setEditSupporterAvatar(compressed);
                                      } catch (err) {
                                        setFeedback(err instanceof Error ? err.message : 'Invalid photo.');
                                      }
                                    }}
                                  />
                                </label>

                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setEditingSupporterId(null)}
                                    className="py-1.5 px-3 rounded-lg bg-white border border-[#a68d6a]/30 text-xs font-bold text-[#593e28] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleSaveSupporterEdit(item)}
                                    className="py-1.5 px-3.5 rounded-lg bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
                                  >
                                    Save Supporter
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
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

      {/* Admin File Preview Lightbox */}
      {adminPreview && (
        <div
          onClick={() => setAdminPreview(null)}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/70 backdrop-blur-md"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="liquid-glass-menu w-full max-w-[780px] max-h-[88vh] rounded-[24px] p-4 flex flex-col gap-3 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#a68d6a]/25 pb-2">
              <p className="text-sm font-extrabold text-[#241407] truncate">{adminPreview.file.name}</p>
              <button
                type="button"
                onClick={() => setAdminPreview(null)}
                className="h-8 w-8 rounded-full bg-white/85 flex items-center justify-center text-[#241407] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 min-h-[240px] max-h-[68vh] overflow-auto rounded-2xl bg-[#fffaf2] border border-[#a68d6a]/25 flex items-center justify-center p-2">
              {adminPreview.file.mimeType.startsWith('image/') ? (
                <img src={adminPreview.url} alt={adminPreview.file.name} className="max-w-full max-h-[64vh] object-contain" />
              ) : adminPreview.file.mimeType.startsWith('video/') ? (
                <video src={adminPreview.url} controls className="max-w-full max-h-[64vh]" />
              ) : adminPreview.file.mimeType.startsWith('audio/') ? (
                <audio src={adminPreview.url} controls className="w-full max-w-md" />
              ) : (
                <iframe src={adminPreview.url} title={adminPreview.file.name} className="w-full h-[62vh] border-0" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
