import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Eye, EyeOff, FolderPlus, RefreshCw, X } from 'lucide-react';
import {
  checkPasswordStrength,
  createCloudFolder,
  generateSecurePassword,
  PublicFolderItem,
} from '../services/vaultApi';

interface CreateFolderWizardProps {
  onClose: () => void;
  onFolderCreated: (folder: PublicFolderItem) => void;
  onOpenFolder: (folderId: string) => void;
}

export const CreateFolderWizard: React.FC<CreateFolderWizardProps> = ({
  onClose,
  onFolderCreated,
  onOpenFolder,
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [folderName, setFolderName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const strength = checkPasswordStrength(password);

  const handleStep1Next = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    if (folderName.trim().length < 2) {
      setErrorMessage('Enter a folder name (at least 2 characters).');
      return;
    }
    setStep(2);
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage('');

    if (!strength.valid) {
      setErrorMessage('At least 8 characters with uppercase, lowercase, number, and symbol.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await createCloudFolder({
        name: folderName.trim(),
        password,
      });
      onFolderCreated(result.folder);
      onClose();
      onOpenFolder(result.folder.id);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not create folder.');
      setIsSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/45 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Create your folder"
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="liquid-glass-menu relative w-full max-w-[440px] rounded-[28px] p-5 sm:p-6 shadow-[0_24px_56px_-12px_rgba(65,45,20,0.42)] flex flex-col gap-4 text-left"
      >
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#a68d6a]/25 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#2c1708] text-[#fffaf2] flex items-center justify-center shrink-0">
              <FolderPlus className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-['Outfit',sans-serif] font-extrabold text-base sm:text-lg text-[#241407] leading-tight">
                Create your folder
              </h2>
              <p className="text-xs font-medium text-[#6d5138] tabular-nums">
                Step {step} of 2 · {step === 1 ? 'Folder Name' : 'Folder Password'}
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

        {/* Step Bar */}
        <div className="grid grid-cols-2 gap-1.5" aria-hidden="true">
          <div className="h-1.5 rounded-full bg-[#2c1708]" />
          <div className={`h-1.5 rounded-full transition-colors ${step === 2 ? 'bg-[#2c1708]' : 'bg-[#a68d6a]/25'}`} />
        </div>

        {/* STEP 1 — Folder Name Only */}
        {step === 1 && (
          <form onSubmit={handleStep1Next} className="flex flex-col gap-4">
            <div>
              <label htmlFor="create-folder-name" className="block text-xs font-bold text-[#3a2210] mb-1.5">
                Folder Name
              </label>
              <input
                id="create-folder-name"
                type="text"
                required
                autoFocus
                maxLength={80}
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
                placeholder="e.g. Funzy Tech or ft.3"
                className="w-full px-3.5 py-3 rounded-xl bg-white/90 border border-[#a68d6a]/35 text-sm font-medium text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
              />
            </div>

            {errorMessage && (
              <p className="text-xs font-semibold text-rose-700">{errorMessage}</p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                className="py-2.5 px-6 rounded-xl bg-[#2c1708] hover:bg-black text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm cursor-pointer transition-colors"
              >
                Next
              </button>
            </div>
          </form>
        )}

        {/* STEP 2 — Single Password Input (No Confirm Password) */}
        {step === 2 && (
          <form onSubmit={handleCreateFolder} className="flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="create-folder-password" className="text-xs font-bold text-[#3a2210]">
                Folder Password
              </label>
              <button
                type="button"
                onClick={() => {
                  const pw = generateSecurePassword(folderName);
                  setPassword(pw);
                  setShowPassword(true);
                  setErrorMessage('');
                }}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#593e28] hover:text-[#241407] cursor-pointer py-1 px-2 rounded-lg hover:bg-white/60 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Generate Secure Password
              </button>
            </div>

            <div className="relative">
              <input
                id="create-folder-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoFocus
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 chars (upper, lower, number, symbol)"
                className="w-full pl-3.5 pr-11 py-3 rounded-xl bg-white/90 border border-[#a68d6a]/35 text-sm font-medium text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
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

            {/* Password Strength Bar */}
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
                          ? 'bg-amber-600'
                          : 'bg-rose-600'
                        : 'bg-[#a68d6a]/25'
                    }`}
                  />
                ))}
              </div>
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#6d5138]">
                <span>Strength: {strength.label}</span>
                <span>Derived from name or custom</span>
              </div>
            </div>

            {errorMessage && (
              <p className="text-xs font-semibold text-rose-700">{errorMessage}</p>
            )}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setErrorMessage('');
                  setStep(1);
                }}
                className="py-2.5 px-4 rounded-xl bg-white/75 hover:bg-white text-[#3a2210] border border-[#a68d6a]/35 font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="py-2.5 px-6 rounded-xl bg-[#2c1708] hover:bg-black text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-sm cursor-pointer disabled:opacity-60 transition-colors"
              >
                {isSubmitting ? 'Creating...' : 'Next'}
              </button>
            </div>
          </form>
        )}
      </motion.div>
    </div>
  );
};
