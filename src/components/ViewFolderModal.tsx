import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { FolderLock, FolderOpen, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import {
  formatBytes,
  formatShortDate,
  PublicFolderItem,
  searchSimilarFolders,
} from '../services/vaultApi';
import { TopProgressBar } from './TopProgressBar';

interface ViewFolderModalProps {
  onClose: () => void;
  onSelectFolder: (folder: PublicFolderItem) => void;
}

export const ViewFolderModal: React.FC<ViewFolderModalProps> = ({
  onClose,
  onSelectFolder,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicFolderItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState('');

  const runSearch = useCallback(async (term: string) => {
    setIsSearching(true);
    setError('');
    try {
      const data = await searchSimilarFolders(term);
      setResults(data.folders || []);
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to search folders.');
    } finally {
      setIsSearching(false);
    }
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setHasSearched(false);
      setIsSearching(false);
      setError('');
      return;
    }

    setIsSearching(true);
    setError('');
    const timer = setTimeout(() => {
      void runSearch(trimmed);
    }, 220);

    return () => clearTimeout(timer);
  }, [query, runSearch]);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/45 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="View your folder"
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="liquid-glass-menu relative w-full max-w-[480px] max-h-[88vh] overflow-y-auto rounded-[28px] p-5 sm:p-6 shadow-[0_24px_56px_-12px_rgba(65,45,20,0.42)] flex flex-col gap-4 text-left overflow-x-hidden"
      >
        <TopProgressBar active={isSearching} />
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#a68d6a]/25 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#2c1708] text-[#fffaf2] flex items-center justify-center shrink-0 shadow-sm">
              <FolderOpen className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-['Outfit',sans-serif] font-extrabold text-base sm:text-lg text-[#241407] leading-tight">
                View Your Folders
              </h2>
              <p className="text-xs font-medium text-[#6d5138]">
                Smart search by folder name or spelling
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="h-9 w-9 rounded-full bg-white/75 hover:bg-white text-[#3a2210] border border-white/85 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Smart Folder Name Search Box */}
        <div className="relative">
          <Search className="h-4 w-4 text-[#6d5138] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search folder name (e.g. Shib Kumar, Shiv Kumar)..."
            aria-label="Search folder name"
            className="w-full pl-10 pr-4 py-3 rounded-xl bg-white/95 border border-[#a68d6a]/35 text-sm font-medium text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
          />
        </div>

        {/* Helper Hint Before Typing */}
        {!query.trim() && (
          <div className="rounded-2xl bg-[#fffaf2]/80 border border-[#a68d6a]/30 p-4 flex items-center gap-3 text-xs font-medium text-[#593e28]">
            <Sparkles className="h-4 w-4 text-[#593e28] shrink-0" />
            <span>
              Smart search matches exact, spaced, phonetic, and close-spelling folder names automatically.
            </span>
          </div>
        )}

        {/* Loading */}
        {isSearching && (
          <div className="py-5 text-center text-xs font-semibold text-[#6d5138]">
            Searching folders...
          </div>
        )}

        {/* Error */}
        {!isSearching && error && (
          <div className="rounded-xl bg-rose-50/90 border border-rose-200 p-3 text-center flex flex-col items-center gap-2">
            <p className="text-xs font-semibold text-rose-700">{error}</p>
            <button
              type="button"
              onClick={() => void runSearch(query.trim())}
              className="inline-flex items-center gap-1 py-1 px-3 rounded-lg bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Retry
            </button>
          </div>
        )}

        {/* Empty Results */}
        {!isSearching && !error && hasSearched && results.length === 0 && (
          <div className="rounded-2xl bg-white/75 border border-[#a68d6a]/25 p-5 text-center flex flex-col items-center gap-1.5">
            <FolderLock className="h-6 w-6 text-[#593e28]" />
            <p className="text-sm font-bold text-[#241407]">No matching folder found</p>
            <p className="text-xs font-medium text-[#6d5138]">
              Try checking spelling or enter another part of the folder name.
            </p>
          </div>
        )}

        {/* Matched Folders List */}
        {!isSearching && !error && results.length > 0 && (
          <div className="flex flex-col gap-2 max-h-[320px] overflow-y-auto overscroll-contain pr-1">
            {results.map((folder) => (
              <button
                key={folder.id}
                type="button"
                onClick={() => onSelectFolder(folder)}
                className="w-full rounded-2xl bg-white/85 hover:bg-white border border-white/90 hover:border-[#a68d6a]/55 p-3.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer shadow-2xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <FolderLock className="h-4 w-4 text-[#593e28] shrink-0" />
                    <span className="font-['Outfit',sans-serif] font-extrabold text-sm text-[#241407] truncate">
                      {folder.name}
                    </span>
                  </div>
                  <p className="text-[11px] font-medium text-[#6d5138] tabular-nums mt-0.5 pl-6">
                    {folder.fileCount} {folder.fileCount === 1 ? 'file' : 'files'} · {formatBytes(folder.usedBytes)} · {formatShortDate(folder.createdAt)}
                  </p>
                </div>
                <span className="py-1.5 px-3 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold shrink-0">
                  Open
                </span>
              </button>
            ))}
          </div>
        )}
      </motion.div>
    </div>
  );
};
