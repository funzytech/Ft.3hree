import React, { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  FolderCheck,
  FolderPlus,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  checkFolderUsername,
  checkPasswordStrength,
  createCloudFolder,
  generateMemorableFolderPassword,
  PublicFolderItem,
} from '../services/vaultApi';
import { TopProgressBar } from './TopProgressBar';

interface CreateFolderWizardProps {
  onClose: () => void;
  onFolderCreated: (folder: PublicFolderItem) => void;
  onOpenFolder: (folderIdOrSlug: string) => void;
  getShareUrl: (slugOrId: string) => string;
}

export const CreateFolderWizard: React.FC<CreateFolderWizardProps> = ({
  onClose,
  onFolderCreated,
  onOpenFolder,
  getShareUrl,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [folderName, setFolderName] = useState('');
  const [notAvailableFor, setNotAvailableFor] = useState<string | null>(null);
  const [allowDuplicateSuffix, setAllowDuplicateSuffix] = useState(false);
  const [isCheckingUsername, setIsCheckingUsername] = useState(false);

  const [password, setPassword] = useState('');
  const [hasGeneratedPassword, setHasGeneratedPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(true);
  const [copiedPassword, setCopiedPassword] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [createdFolder, setCreatedFolder] = useState<PublicFolderItem | null>(null);

  const idempotencyKeyRef = useRef<string>(
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `fld_idk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
  );

  const strength = checkPasswordStrength(password);

  const ensureInitialPasswordGenerated = (targetName: string) => {
    if (hasGeneratedPassword) return;
    const generated = generateMemorableFolderPassword(targetName);
    setPassword(generated);
    setHasGeneratedPassword(true);
    setShowPassword(true);
    setCopiedPassword(false);
  };

  const handleStep1Next = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCheckingUsername) return;
    setErrorMessage('');

    const trimmed = folderName.trim();
    if (trimmed.length < 2) {
      setErrorMessage('Enter a folder username (at least 2 characters).');
      return;
    }

    setIsCheckingUsername(true);
    try {
      const check = await checkFolderUsername(trimmed);
      if (check.available) {
        setNotAvailableFor(null);
        setAllowDuplicateSuffix(false);
        ensureInitialPasswordGenerated(trimmed);
        setStep(2);
        return;
      }

      if (notAvailableFor !== trimmed) {
        setNotAvailableFor(trimmed);
        setErrorMessage('Not Available');
        return;
      }

      // Second Next click on an unavailable folder username: duplicate last character until available
      setFolderName(check.suggestedName);
      setNotAvailableFor(null);
      setAllowDuplicateSuffix(true);
      setErrorMessage('');
      ensureInitialPasswordGenerated(check.suggestedName);
      setStep(2);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to check username.');
    } finally {
      setIsCheckingUsername(false);
    }
  };

  const handleGeneratePasswordOnce = () => {
    if (hasGeneratedPassword) return;
    const nextPw = generateMemorableFolderPassword(folderName.trim() || 'Folder');
    setPassword(nextPw);
    setHasGeneratedPassword(true);
    setShowPassword(true);
    setCopiedPassword(false);
    setErrorMessage('');
  };

  const handleCopyPassword = async () => {
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 1800);
    } catch {
      setErrorMessage('Could not copy automatically. Select and copy the password manually.');
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage('');

    if (!strength.valid) {
      setErrorMessage('Use at least 6 characters with uppercase, lowercase, and numbers or @ symbol (e.g. Shiv@27).');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await createCloudFolder({
        name: folderName.trim(),
        password,
        allowDuplicateSuffix,
        idempotencyKey: idempotencyKeyRef.current,
      });
      setCreatedFolder(result.folder);
      onFolderCreated(result.folder);
      setStep(3);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not create folder.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const permanentUrl = createdFolder ? getShareUrl(createdFolder.slug || createdFolder.id) : '';

  const handleCopyPermanentLink = async () => {
    if (!permanentUrl) return;
    try {
      await navigator.clipboard.writeText(permanentUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      setErrorMessage('Select the link and copy manually.');
    }
  };

  const stepLabel =
    step === 1
      ? 'Folder Username'
      : step === 2
      ? 'Password Security'
      : 'Folder Ready';

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/45 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Create New Folder"
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="liquid-glass-menu relative w-full max-w-[460px] rounded-[28px] p-5 sm:p-6 shadow-[0_24px_56px_-12px_rgba(65,45,20,0.42)] flex flex-col gap-4 text-left overflow-hidden"
      >
        <TopProgressBar active={isCheckingUsername || isSubmitting} />
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#a68d6a]/25 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#2c1708] text-[#fffaf2] flex items-center justify-center shrink-0 shadow-sm">
              {step === 3 ? <FolderCheck className="h-4 w-4" /> : <FolderPlus className="h-4 w-4" />}
            </div>
            <div>
              <h2 className="font-['Outfit',sans-serif] font-extrabold text-base sm:text-lg text-[#241407] leading-tight">
                {step === 3 ? 'Folder Created' : 'Create New Folder'}
              </h2>
              <p className="text-xs font-medium text-[#6d5138] tabular-nums">
                Step {step} of 3 · {stepLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close"
            className="h-9 w-9 rounded-full bg-white/75 hover:bg-white text-[#3a2210] border border-white/85 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-Step Progress Bar */}
        <div className="grid grid-cols-3 gap-1.5" aria-hidden="true">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className={`h-1.5 rounded-full transition-colors ${
                step >= idx ? 'bg-[#2c1708]' : 'bg-[#a68d6a]/25'
              }`}
            />
          ))}
        </div>

        {/* STEP 1 — Username of Folder */}
        {step === 1 && (
          <form onSubmit={handleStep1Next} className="flex flex-col gap-4">
            <div>
              <label htmlFor="create-folder-name" className="block text-xs font-bold text-[#3a2210] mb-1.5">
                Username of folder
              </label>
              <input
                id="create-folder-name"
                type="text"
                required
                autoFocus
                maxLength={80}
                value={folderName}
                onChange={(e) => {
                  setFolderName(e.target.value);
                  setNotAvailableFor(null);
                  setAllowDuplicateSuffix(false);
                  setErrorMessage('');
                }}
                placeholder="e.g. Shiv or FunzyTech"
                className="w-full px-3.5 py-3 rounded-xl bg-white/95 border border-[#a68d6a]/35 text-sm font-medium text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
              />
              <p className="text-[11px] font-medium text-[#6d5138] mt-1.5">
                Creates a permanent direct link for your password-protected folder.
              </p>
            </div>

            {errorMessage && (
              <div className="rounded-xl bg-rose-50/90 border border-rose-200 px-3 py-2 flex flex-col gap-0.5">
                <p className="text-xs font-extrabold text-rose-700">{errorMessage}</p>
                {errorMessage === 'Not Available' && (
                  <p className="text-[11px] font-medium text-rose-800/85">
                    Change the folder username or click Next again to continue with a slightly varied username.
                  </p>
                )}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isCheckingUsername}
                className="py-2.5 px-6 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm cursor-pointer transition-colors shadow-sm disabled:opacity-60"
              >
                {isCheckingUsername ? 'Checking...' : 'Next'}
              </button>
            </div>
          </form>
        )}

        {/* STEP 2 — Stylized Username-Based Password Creation */}
        {step === 2 && (
          <form onSubmit={handleCreateFolder} className="flex flex-col gap-3.5">
            <div className="rounded-xl bg-white/75 border border-white/90 px-3 py-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-[#6d5138]">Folder Username</span>
              <span className="font-extrabold text-[#241407] truncate max-w-[230px]">
                {folderName.trim()}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="create-folder-password" className="text-xs font-bold text-[#3a2210]">
                Folder Password
              </label>

              <div className="flex items-center gap-1.5">
                {!hasGeneratedPassword ? (
                  <button
                    type="button"
                    onClick={handleGeneratePasswordOnce}
                    className="inline-flex items-center gap-1.5 text-xs font-bold bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] cursor-pointer py-1.5 px-3 rounded-lg shadow-xs transition-colors"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Generate Once</span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 px-2 py-1">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Generated Once
                  </span>
                )}

                {password && (
                  <button
                    type="button"
                    onClick={handleCopyPassword}
                    className="inline-flex items-center gap-1 text-xs font-bold bg-white hover:bg-[#f7efe1] text-[#3a2210] border border-[#a68d6a]/35 cursor-pointer py-1.5 px-2.5 rounded-lg transition-colors"
                  >
                    {copiedPassword ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-700" />
                        <span className="text-emerald-700">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 text-[#593e28]" />
                        <span>Copy Password</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="relative">
              <input
                id="create-folder-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoFocus
                maxLength={128}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setCopiedPassword(false);
                }}
                placeholder="Click Generate or enter a strong password"
                className="w-full pl-3.5 pr-11 py-3 rounded-xl bg-white/95 border border-[#a68d6a]/35 font-mono text-sm font-medium text-[#241407] placeholder-[#9c8269] placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-[#593e28]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 flex items-center justify-center rounded-lg text-[#6d5138] hover:text-[#241407] cursor-pointer"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            {/* Strength Indicator */}
            <div className="flex flex-col gap-1">
              <div className="grid grid-cols-4 gap-1.5">
                {[1, 2, 3, 4].map((lvl) => (
                  <div
                    key={lvl}
                    className={`h-1.5 rounded-full transition-colors ${
                      strength.score >= lvl
                        ? strength.score >= 4
                          ? 'bg-emerald-700'
                          : strength.score >= 3
                          ? 'bg-[#593e28]'
                          : 'bg-rose-600'
                        : 'bg-[#a68d6a]/25'
                    }`}
                  />
                ))}
              </div>
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#6d5138]">
                <span>Strength: {strength.label}</span>
                <span>Only admin can reset forgotten passwords</span>
              </div>
            </div>

            <div className="rounded-xl bg-[#fffaf2]/90 border border-[#a68d6a]/35 px-3 py-2 flex items-start gap-2 text-[11px] font-medium text-[#593e28]">
              <ShieldCheck className="h-4 w-4 text-[#2c1708] shrink-0 mt-0.5" />
              <span>Save this password before creating. Every access strictly requires this password.</span>
            </div>

            {errorMessage && <p className="text-xs font-semibold text-rose-700">{errorMessage}</p>}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setErrorMessage('');
                  setStep(1);
                }}
                className="py-2.5 px-4 rounded-xl bg-white/80 hover:bg-white text-[#3a2210] border border-[#a68d6a]/35 font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !strength.valid}
                className="py-2.5 px-6 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm cursor-pointer disabled:opacity-50 transition-colors shadow-sm"
              >
                {isSubmitting ? 'Creating Folder...' : 'Create Folder'}
              </button>
            </div>
          </form>
        )}

        {/* STEP 3 — Created Folder Confirmation + Permanent URL (Strictly Locked) */}
        {step === 3 && createdFolder && (
          <div className="flex flex-col gap-4">
            <div className="rounded-2xl bg-white/85 border border-white/95 p-4 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#6d5138]">Permanent Folder Link</span>
                <span className="text-[11px] font-bold text-emerald-700">Active &amp; Password-Locked</span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={permanentUrl}
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                  aria-label="Permanent Folder Link"
                  className="flex-1 px-3 py-2 rounded-xl bg-[#faf4ea] border border-[#a68d6a]/35 text-xs font-mono text-[#241407] select-all"
                />
                <button
                  type="button"
                  onClick={handleCopyPermanentLink}
                  className="py-2 px-3.5 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0 shadow-xs"
                >
                  {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedLink ? 'Copied' : 'Copy Link'}</span>
                </button>
              </div>

              <p className="text-[11px] font-medium text-[#6d5138]">
                Anyone opening this folder (including now) must enter its password to unlock.
              </p>
            </div>

            {errorMessage && <p className="text-xs font-semibold text-rose-700">{errorMessage}</p>}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="py-2.5 px-4 rounded-xl bg-white/80 hover:bg-white text-[#3a2210] border border-[#a68d6a]/35 font-bold text-sm cursor-pointer"
              >
                Done
              </button>
              <button
                type="button"
                onClick={() => onOpenFolder(createdFolder.slug || createdFolder.id)}
                className="py-2.5 px-5 rounded-xl bg-[#2c1708] hover:bg-[#1e0f05] text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
              >
                <span>Open Folder</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </motion.div>
    </div>
  );
};
