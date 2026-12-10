import React, { useCallback, useEffect, useState } from 'react';
import { Flag, FolderLock, FolderOpen, Plus, Search } from 'lucide-react';
import {
  formatBytes,
  formatShortDate,
  listPublicFolders,
  PublicFolderItem,
  reportFolderAbuse,
} from '../services/vaultApi';

interface FolderDirectoryProps {
  refreshSignal: number;
  onCreateFolder: () => void;
  onOpenFolder: (folderId: string) => void;
}

export const FolderDirectory: React.FC<FolderDirectoryProps> = ({
  refreshSignal,
  onCreateFolder,
  onOpenFolder,
}) => {
  const [folders, setFolders] = useState<PublicFolderItem[]>([]);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  const [reportingFolderId, setReportingFolderId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [reportFeedback, setReportFeedback] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 260);
    return () => clearTimeout(timer);
  }, [search]);

  const loadFolders = useCallback(async () => {
    setIsLoading(true);
    setError('');
    try {
      const data = await listPublicFolders({
        search: debouncedSearch,
        sort,
        page,
        limit: 6,
      });
      setFolders(data.folders);
      setTotalPages(data.totalPages);
      setTotal(data.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load directory.');
    } finally {
      setIsLoading(false);
    }
  }, [debouncedSearch, sort, page]);

  useEffect(() => {
    loadFolders();
  }, [loadFolders, refreshSignal]);

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportingFolderId) return;
    try {
      await reportFolderAbuse(reportingFolderId, reportReason);
      setReportFeedback('Report submitted for review.');
      setReportReason('');
      setTimeout(() => {
        setReportingFolderId(null);
        setReportFeedback('');
      }, 1500);
    } catch (err) {
      setReportFeedback(err instanceof Error ? err.message : 'Failed to submit report.');
    }
  };

  return (
    <section
      aria-label="Public Folder Directory"
      className="relative z-10 w-full max-w-[960px] mx-auto mt-6"
    >
      <div className="liquid-glass-menu rounded-[28px] p-5 sm:p-6 shadow-[0_18px_42px_-12px_rgba(95,70,40,0.28)] flex flex-col gap-4">
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Directory Header + Search + Sort */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-['Outfit',sans-serif] font-extrabold text-lg sm:text-xl text-[#241407] tracking-tight">
              Public Folder Directory
            </h2>
            <p className="text-xs font-medium text-[#6d5138] tabular-nums">
              {total} {total === 1 ? 'protected folder' : 'protected folders'} · Files require password unlock
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:w-56">
              <Search className="h-4 w-4 text-[#7d644d] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search folder or creator..."
                aria-label="Search folders"
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/85 border border-[#a68d6a]/35 text-xs font-semibold text-[#241407] placeholder-[#9c8269] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
              />
            </div>

            <div className="flex items-center p-1 rounded-xl bg-white/60 border border-[#a68d6a]/30 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setSort('newest');
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  sort === 'newest' ? 'bg-[#2c1708] text-[#fffaf2]' : 'text-[#593e28] hover:text-[#241407]'
                }`}
              >
                Newest
              </button>
              <button
                type="button"
                onClick={() => {
                  setSort('oldest');
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  sort === 'oldest' ? 'bg-[#2c1708] text-[#fffaf2]' : 'text-[#593e28] hover:text-[#241407]'
                }`}
              >
                Oldest
              </button>
            </div>
          </div>
        </div>

        {/* Loading State */}
        {isLoading && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-36 rounded-2xl bg-white/50 border border-white/75 animate-pulse"
              />
            ))}
          </div>
        )}

        {/* Error State */}
        {!isLoading && error && (
          <div className="rounded-2xl bg-white/70 border border-rose-200 px-4 py-5 text-center">
            <p className="text-xs font-semibold text-rose-700">{error}</p>
            <button
              type="button"
              onClick={loadFolders}
              className="mt-2 py-1.5 px-4 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Empty State */}
        {!isLoading && !error && folders.length === 0 && (
          <div className="rounded-2xl bg-white/55 border border-white/80 px-5 py-8 text-center flex flex-col items-center gap-2.5">
            <FolderLock className="h-8 w-8 text-[#6d5138]" />
            <h3 className="font-['Outfit',sans-serif] font-bold text-base text-[#241407]">
              {debouncedSearch ? 'No matching folders found' : 'No folders created yet'}
            </h3>
            <p className="text-xs font-medium text-[#6d5138] max-w-sm">
              {debouncedSearch
                ? 'Try a different folder name, creator name, or Folder ID.'
                : 'Create the first password-protected cloud folder to securely store and share files.'}
            </p>
            {!debouncedSearch && (
              <button
                type="button"
                onClick={onCreateFolder}
                className="mt-1 inline-flex items-center gap-1.5 py-2.5 px-5 rounded-xl bg-[#2c1708] hover:bg-black text-[#fffaf2] text-xs font-bold cursor-pointer transition-colors"
              >
                <Plus className="h-4 w-4" />
                Create your folder
              </button>
            )}
          </div>
        )}

        {/* Populated Directory Grid */}
        {!isLoading && !error && folders.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {folders.map((folder) => (
              <article
                key={folder.id}
                className="rounded-2xl bg-white/72 hover:bg-white/90 border border-white/90 p-4 flex flex-col justify-between gap-3 transition-colors shadow-2xs"
              >
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-['Outfit',sans-serif] font-extrabold text-sm sm:text-[15px] text-[#241407] leading-snug line-clamp-1">
                      {folder.name}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setReportingFolderId(folder.id);
                        setReportReason('');
                        setReportFeedback('');
                      }}
                      title="Report abuse"
                      aria-label={`Report ${folder.name}`}
                      className="p-1.5 rounded-lg text-[#8a7057] hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                    >
                      <Flag className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <p className="text-xs font-semibold text-[#593e28] truncate">
                    By {folder.creatorName}
                  </p>

                  {/* Clean unboxed typographic metadata (no pill clutter) */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[#6d5138] tabular-nums">
                    <span className="inline-flex items-center gap-1 font-semibold text-[#3a2210]">
                      <FolderLock className="h-3 w-3" />
                      Password Protected
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatShortDate(folder.createdAt)}</span>
                  </div>

                  <div className="text-[11px] font-medium text-[#7d644d] tabular-nums">
                    {folder.fileCount} {folder.fileCount === 1 ? 'file' : 'files'} · {formatBytes(folder.usedBytes)}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onOpenFolder(folder.id)}
                  className="w-full py-2 px-4 rounded-xl bg-[#2c1708] hover:bg-black text-[#fffaf2] font-['Outfit',sans-serif] font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Open Folder
                </button>
              </article>
            ))}
          </div>
        )}

        {/* Pagination */}
        {!isLoading && totalPages > 1 && (
          <div className="flex items-center justify-between pt-2 border-t border-[#a68d6a]/20 text-xs font-bold text-[#593e28]">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="py-1.5 px-3.5 rounded-xl bg-white/75 hover:bg-white border border-[#a68d6a]/30 disabled:opacity-45 cursor-pointer"
            >
              Previous
            </button>
            <span className="tabular-nums">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="py-1.5 px-3.5 rounded-xl bg-white/75 hover:bg-white border border-[#a68d6a]/30 disabled:opacity-45 cursor-pointer"
            >
              Next
            </button>
          </div>
        )}
      </div>

      {/* Inline Abuse Report Dialog */}
      {reportingFolderId && (
        <div
          onClick={() => setReportingFolderId(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitReport}
            className="liquid-glass-menu w-full max-w-[380px] rounded-2xl p-5 flex flex-col gap-3 shadow-2xl"
          >
            <h3 className="font-['Outfit',sans-serif] font-extrabold text-base text-[#241407]">
              Report Folder
            </h3>
            <p className="text-xs font-medium text-[#6d5138]">
              Describe why this folder violates guidelines (e.g. spam or unsafe files).
            </p>
            <textarea
              required
              minLength={5}
              maxLength={300}
              rows={3}
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="Reason for report..."
              className="w-full p-2.5 rounded-xl bg-white/90 border border-[#a68d6a]/35 text-xs font-medium text-[#241407] focus:outline-none focus:ring-2 focus:ring-[#593e28]"
            />
            {reportFeedback && (
              <p className="text-xs font-semibold text-[#3a2210]">{reportFeedback}</p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportingFolderId(null)}
                className="py-2 px-3.5 rounded-xl bg-white/75 text-xs font-bold text-[#3a2210] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="py-2 px-4 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
              >
                Submit Report
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};
