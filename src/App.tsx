/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback } from 'react';
import paperTexture from './assets/images/crumpled_paper_texture_1791451700388.jpg';
import confetti from 'canvas-confetti';
import { motion } from 'framer-motion';
import { FolderOpen, FolderPlus, IndianRupee } from 'lucide-react';
import { DonationCelebration } from './components/DonationCelebration';
import { CreateFolderWizard } from './components/CreateFolderWizard';
import { ViewFolderModal } from './components/ViewFolderModal';
import { FolderExplorerModal } from './components/FolderExplorerModal';
import { VaultAdminModal } from './components/VaultAdminModal';
import { PaymentSectionModal } from './components/PaymentSectionModal';

const UPI_ID = 'FT.3hree@okaxis';
const PROFILE_IMAGE_FILENAME = 'IMG_20261210_192106_618f9b27.jpg';

const BUBBLES = [
  { id: 1, size: 48, left: '12%', duration: '28s', delay: '1.0s' },
  { id: 2, size: 30, left: '26%', duration: '34s', delay: '4.5s' },
  { id: 3, size: 64, left: '44%', duration: '30s', delay: '8.0s' },
  { id: 4, size: 36, left: '62%', duration: '26s', delay: '2.2s' },
  { id: 5, size: 54, left: '78%', duration: '32s', delay: '6.8s' },
  { id: 6, size: 28, left: '90%', duration: '29s', delay: '11.0s' },
];

// Synthesize BOTH crisp party-popper pop/crackle burst AND celebratory chime at a gentle lowered volume
const playCelebrationSound = () => {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      ctx.resume();
    }
    const now = ctx.currentTime;

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.24, now);
    masterGain.connect(ctx.destination);

    const popOsc = ctx.createOscillator();
    const popGain = ctx.createGain();
    popOsc.type = 'sine';
    popOsc.frequency.setValueAtTime(240, now);
    popOsc.frequency.exponentialRampToValueAtTime(52, now + 0.08);
    popGain.gain.setValueAtTime(0.8, now);
    popGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    popOsc.connect(popGain);
    popGain.connect(masterGain);
    popOsc.start(now);
    popOsc.stop(now + 0.1);

    const burstOffsets = [
      { delay: 0, dur: 0.11, freqStart: 1400, freqEnd: 220, amp: 0.85 },
      { delay: 0.055, dur: 0.065, freqStart: 2200, freqEnd: 650, amp: 0.5 },
      { delay: 0.11, dur: 0.055, freqStart: 2600, freqEnd: 900, amp: 0.36 },
    ];

    burstOffsets.forEach(({ delay, dur, freqStart, freqEnd, amp }) => {
      const start = now + delay;
      const bufferSize = Math.floor(ctx.sampleRate * dur);
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * (dur * 0.28)));
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.setValueAtTime(1.1, start);
      filter.frequency.setValueAtTime(freqStart, start);
      filter.frequency.exponentialRampToValueAtTime(freqEnd, start + dur);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(amp, start);
      gain.gain.exponentialRampToValueAtTime(0.008, start + dur);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);
      noise.start(start);
    });

    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((freq, idx) => {
      const start = now + 0.04 + idx * 0.045;
      const osc = ctx.createOscillator();
      const oscGain = ctx.createGain();
      osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, start);
      oscGain.gain.setValueAtTime(0, now);
      oscGain.gain.setValueAtTime(0.2, start);
      oscGain.gain.exponentialRampToValueAtTime(0.001, start + 0.62);
      osc.connect(oscGain);
      oscGain.connect(masterGain);
      osc.start(start);
      osc.stop(start + 0.68);
    });
  } catch {
    // Audio playback blocked or unavailable
  }
};

const KNOWN_APP_ROUTES = new Set(['pay', 'donate', 'admin', 'ft-3', 'vault', 'folder']);

// Lightweight route helpers supporting root (/), GitHub Pages project sites (/<repo>), and user sites (/)
function getBasePath(): string {
  if (typeof window === 'undefined') return '';
  const injected = (window as unknown as { __APP_BASE_PATH__?: string }).__APP_BASE_PATH__;
  if (typeof injected === 'string' && injected.startsWith('/')) {
    return injected.replace(/\/+$/, '');
  }
  const metaEl = document.querySelector('meta[name="app-base-path"]');
  const metaBase = metaEl?.getAttribute('content')?.trim() || '';
  if (metaBase.startsWith('/')) {
    return metaBase.replace(/\/+$/, '');
  }
  if (window.location.hostname.includes('github.io')) {
    const segs = (window.location.pathname || '/').split('/').filter(Boolean);
    if (segs.length > 0 && !KNOWN_APP_ROUTES.has(segs[0].toLowerCase())) {
      return `/${segs[0]}`;
    }
  }
  return '';
}

function getCurrentRouteInfo(): {
  route: string;
  folderId: string | null;
  adminFlag: boolean;
} {
  if (typeof window === 'undefined') return { route: '/', folderId: null, adminFlag: false };
  let path = (window.location.pathname || '/').trim();
  const basePath = getBasePath();
  if (basePath && path.toLowerCase().startsWith(basePath.toLowerCase())) {
    path = path.slice(basePath.length);
  }
  let folderId: string | null = null;
  let adminFlag = false;

  const search = window.location.search;
  if (search) {
    try {
      const params = new URLSearchParams(search);
      const qRoute = params.get('route') || params.get('p');
      if (qRoute) {
        path = qRoute.startsWith('/') ? qRoute : '/' + qRoute;
      }
      const fParam = params.get('folder');
      if (fParam && /^[a-zA-Z0-9_-]{1,64}$/.test(fParam)) {
        folderId = fParam;
      }
      if (params.get('admin') === '1') {
        adminFlag = true;
      }
    } catch {}
  }

  const normalizedLower = path.toLowerCase().replace(/\/+$/, '') || '/';
  const folderMatch = path.match(/^\/(?:ft-3|vault|folder)\/([a-zA-Z0-9_-]{1,64})\/?$/);
  if (folderMatch) {
    folderId = folderMatch[1];
  }
  if (normalizedLower === '/admin') {
    adminFlag = true;
  }

  return { route: normalizedLower, folderId, adminFlag };
}

function syncBrowserUrl(route: string, replace = false): void {
  if (typeof window === 'undefined') return;
  try {
    const basePath = getBasePath();
    const normalized = route === '/' ? (basePath ? `${basePath}/` : '/') : `${basePath}${route}`;
    if (window.location.pathname === normalized && !window.location.search.includes('route=')) return;
    if (replace) {
      window.history.replaceState({ route }, '', normalized);
    } else {
      window.history.pushState({ route }, '', normalized);
    }
  } catch {}
}

export default function App() {
  // Payment Section Modal State (bottom-right circular Pay button)
  const [isDonateModalOpen, setIsDonateModalOpen] = useState<boolean>(false);
  const [isDonateModalClosing, setIsDonateModalClosing] = useState<boolean>(false);
  const [showDonationThankYou, setShowDonationThankYou] = useState<boolean>(false);
  const [isDonationThankYouClosing, setIsDonationThankYouClosing] = useState<boolean>(false);
  const [completedDonationAmount, setCompletedDonationAmount] = useState<number | null>(null);
  const [logoError, setLogoError] = useState<boolean>(false);

  // Cloud Folder Storage UI State
  const [isCreateWizardOpen, setIsCreateWizardOpen] = useState<boolean>(false);
  const [isViewFolderOpen, setIsViewFolderOpen] = useState<boolean>(false);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [isAdminModalOpen, setIsAdminModalOpen] = useState<boolean>(false);

  const profileImageSrc = `${getBasePath()}/assets/aistudio/${PROFILE_IMAGE_FILENAME}`;

  const triggerHaptic = useCallback((pattern: number | number[] = 15) => {
    try {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate(pattern);
      }
    } catch {}
  }, []);

  // GitHub-style Repo/Folder share link (/ft-3/<folder-slug>)
  const getShareUrl = useCallback((slugOrId: string) => {
    if (typeof window === 'undefined') return `/ft-3/${slugOrId}`;
    const base = getBasePath();
    return `${window.location.origin}${base}/ft-3/${encodeURIComponent(slugOrId)}`;
  }, []);

  // Desktop vs Mobile/Tablet detection
  const [isDesktopDevice, setIsDesktopDevice] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const ua = (navigator.userAgent || '').toLowerCase();
    const isIPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    const isMobileOrTabletUA =
      /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini|mobile|tablet/i.test(ua) ||
      isIPadOS;
    if (isMobileOrTabletUA) return false;
    const isTouchOnly = window.matchMedia('(pointer: coarse) and (hover: none)').matches;
    if (isTouchOnly) return false;
    const hasFinePointer = window.matchMedia('(pointer: fine)').matches;
    const isWide = window.innerWidth >= 1024;
    return (isWide || hasFinePointer) && !isMobileOrTabletUA;
  });

  useEffect(() => {
    const handleDeviceCheck = () => {
      const ua = (navigator.userAgent || '').toLowerCase();
      const isIPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
      const isMobileOrTabletUA =
        /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini|mobile|tablet/i.test(ua) ||
        isIPadOS;
      if (isMobileOrTabletUA) {
        setIsDesktopDevice(false);
        return;
      }
      const isTouchOnly = window.matchMedia('(pointer: coarse) and (hover: none)').matches;
      if (isTouchOnly) {
        setIsDesktopDevice(false);
        return;
      }
      const hasFinePointer = window.matchMedia('(pointer: fine)').matches;
      const isWide = window.innerWidth >= 1024;
      setIsDesktopDevice((isWide || hasFinePointer) && !isMobileOrTabletUA);
    };

    window.addEventListener('resize', handleDeviceCheck);
    return () => window.removeEventListener('resize', handleDeviceCheck);
  }, []);

  // Direct route handling (/pay, /donate, /pay/thanks, /ft-3/:slug, /folder/:id, ?folder=, /admin, ?admin=1)
  useEffect(() => {
    const applyRouteState = () => {
      const { route, folderId, adminFlag } = getCurrentRouteInfo();

      if (folderId) {
        setActiveFolderId(folderId);
        setIsDonateModalOpen(false);
        setShowDonationThankYou(false);
        setIsAdminModalOpen(false);
        return;
      }

      if (adminFlag) {
        setIsAdminModalOpen(true);
        setActiveFolderId(null);
        setIsDonateModalOpen(false);
        setShowDonationThankYou(false);
        return;
      }

      if (route === '/pay' || route === '/donate') {
        setShowDonationThankYou(false);
        setIsDonationThankYouClosing(false);
        setIsDonateModalOpen(true);
        setIsDonateModalClosing(false);
        setActiveFolderId(null);
        setIsAdminModalOpen(false);
      } else if (route === '/pay/thanks') {
        setIsDonateModalOpen(false);
        setIsDonateModalClosing(false);
        setShowDonationThankYou(true);
        setIsDonationThankYouClosing(false);
        setActiveFolderId(null);
        setIsAdminModalOpen(false);
      } else {
        setIsDonateModalOpen(false);
        setIsDonateModalClosing(false);
        setShowDonationThankYou(false);
        setIsDonationThankYouClosing(false);
        setActiveFolderId(null);
        setIsAdminModalOpen(false);
      }
    };

    applyRouteState();
    const initial = getCurrentRouteInfo();
    if (initial.route === '/pay' || initial.route === '/donate') {
      syncBrowserUrl('/pay', true);
    } else if (initial.route === '/pay/thanks') {
      syncBrowserUrl('/pay/thanks', true);
    }

    const onPopState = () => applyRouteState();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleOpenDonateModal = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    triggerHaptic(15);
    setShowDonationThankYou(false);
    setIsDonationThankYouClosing(false);
    setIsDonateModalOpen(true);
    setIsDonateModalClosing(false);
    syncBrowserUrl('/pay', false);
  };

  const handleCloseDonateModal = useCallback(() => {
    if (isDonateModalClosing) return;
    setIsDonateModalClosing(true);
    syncBrowserUrl('/', false);
    setTimeout(() => {
      setIsDonateModalOpen(false);
      setIsDonateModalClosing(false);
    }, 240);
  }, [isDonateModalClosing]);

  const handleCloseThankYou = useCallback(() => {
    if (isDonationThankYouClosing) return;
    setIsDonationThankYouClosing(true);
    syncBrowserUrl('/', false);
    setTimeout(() => {
      setShowDonationThankYou(false);
      setIsDonationThankYouClosing(false);
    }, 240);
  }, [isDonationThankYouClosing]);

  const handleOpenFolder = useCallback((folderIdOrSlug: string) => {
    setActiveFolderId(folderIdOrSlug);
    syncBrowserUrl(`/ft-3/${folderIdOrSlug}`, false);
  }, []);

  const handleCloseFolder = useCallback(() => {
    setActiveFolderId(null);
    syncBrowserUrl('/', false);
  }, []);

  const handleOpenAdmin = useCallback(() => {
    setIsAdminModalOpen(true);
    syncBrowserUrl('/admin', false);
  }, []);

  const handleCloseAdmin = useCallback(() => {
    setIsAdminModalOpen(false);
    syncBrowserUrl('/', false);
  }, []);

  // Escape key closes active modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showDonationThankYou && !isDonationThankYouClosing) {
        handleCloseThankYou();
      } else if (isDonateModalOpen && !isDonateModalClosing) {
        handleCloseDonateModal();
      } else if (isCreateWizardOpen) {
        setIsCreateWizardOpen(false);
      } else if (isViewFolderOpen) {
        setIsViewFolderOpen(false);
      } else if (activeFolderId) {
        handleCloseFolder();
      } else if (isAdminModalOpen) {
        handleCloseAdmin();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    showDonationThankYou,
    isDonationThankYouClosing,
    isDonateModalOpen,
    isDonateModalClosing,
    isCreateWizardOpen,
    isViewFolderOpen,
    activeFolderId,
    isAdminModalOpen,
    handleCloseThankYou,
    handleCloseDonateModal,
    handleCloseFolder,
    handleCloseAdmin,
  ]);

  const fireCelebrationFanfare = useCallback(() => {
    const palette = ['#f59e0b', '#d97706', '#fbbf24', '#f43f5e', '#10b981', '#fde68a'];
    try {
      confetti({
        particleCount: 65,
        spread: 68,
        startVelocity: 36,
        origin: { x: 0.5, y: 0.62 },
        colors: palette,
      });
      setTimeout(() => {
        try {
          confetti({
            particleCount: 38,
            angle: 60,
            spread: 55,
            startVelocity: 40,
            origin: { x: 0.14, y: 0.68 },
            colors: palette,
          });
          confetti({
            particleCount: 38,
            angle: 120,
            spread: 55,
            startVelocity: 40,
            origin: { x: 0.86, y: 0.68 },
            colors: palette,
          });
        } catch {}
      }, 220);
    } catch {}

    try {
      playCelebrationSound();
    } catch {}
  }, []);

  const handleConfirmContribution = (amount: number | null) => {
    setCompletedDonationAmount(amount);
    fireCelebrationFanfare();

    setTimeout(() => {
      setIsDonateModalOpen(false);
      setIsDonateModalClosing(false);
      setShowDonationThankYou(true);
      setIsDonationThankYouClosing(false);
      syncBrowserUrl('/pay/thanks', false);
    }, 260);
  };

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden bg-exact-warm flex flex-col items-center justify-center px-4 py-8">
      {/* Aesthetic Parchment Paper Texture Layer */}
      <div
        className="pointer-events-none fixed -inset-4 bg-cover bg-center bg-no-repeat opacity-[0.24] mix-blend-multiply blur-[1px]"
        style={{ backgroundImage: `url(${paperTexture})` }}
        aria-hidden="true"
      />

      {/* Fine Paper Fiber Grain Overlay */}
      <div
        className="pointer-events-none fixed inset-0 opacity-[0.12] mix-blend-color-burn"
        style={{
          backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 240 240' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noiseFilter'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.75' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)'/%3E%3C/svg%3E")`,
        }}
        aria-hidden="true"
      />

      {/* Subtle Floating Warm Bubbles */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        {BUBBLES.map((bubble) => (
          <div
            key={bubble.id}
            className="floating-bubble-soft"
            style={{
              width: `${bubble.size}px`,
              height: `${bubble.size}px`,
              left: bubble.left,
              animationDuration: bubble.duration,
              animationDelay: bubble.delay,
            }}
          />
        ))}
      </div>

      {/* Centered Single Hero Card with Two Actions: Create your folder & View your folder */}
      <main className="relative z-10 flex flex-col items-center justify-center w-full max-w-[440px]">
        <motion.div
          initial={{ opacity: 0, y: 14, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="liquid-glass-menu w-full rounded-[32px] px-7 py-9 sm:px-9 sm:py-10 flex flex-col items-center text-center gap-5 shadow-[0_24px_54px_-12px_rgba(95,70,40,0.34)]"
        >
          <div className="glass-glow-rim" aria-hidden="true" />

          {/* Brand Emblem & Identity (FT.3hree · Shiv Kumar) */}
          <div className="flex flex-col items-center gap-3">
            <div className="h-20 w-20 sm:h-22 sm:w-22 rounded-2xl bg-white/85 border-2 border-white/95 shadow-[0_10px_24px_-6px_rgba(65,42,18,0.34)] overflow-hidden flex items-center justify-center p-0.5">
              {!logoError ? (
                <img
                  src={profileImageSrc}
                  alt="FT.3hree"
                  onError={() => setLogoError(true)}
                  className="w-full h-full object-cover object-center rounded-[14px] select-none"
                />
              ) : (
                <span className="font-['Outfit',sans-serif] font-black text-xl text-[#261508]">
                  FT
                </span>
              )}
            </div>

            <div className="flex flex-col items-center gap-1">
              <h1 className="font-['Outfit',sans-serif] font-extrabold text-2xl sm:text-3xl tracking-tight text-debossed">
                FT.3hree
              </h1>
              <p className="text-xs sm:text-sm font-semibold text-[#6d5138]">
                Support Creator · Shiv Kumar
              </p>
            </div>
          </div>

          <p className="text-xs sm:text-sm font-medium text-[#593e28] max-w-[340px] leading-relaxed">
            Create password-protected cloud folders and share files securely in original quality.
          </p>

          {/* Two Folder Action Boxes inside the Centered Card */}
          <div className="w-full max-w-[280px] flex flex-col gap-3 pt-1">
            <button
              type="button"
              onClick={() => {
                triggerHaptic(15);
                setIsCreateWizardOpen(true);
              }}
              className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-[#3a2210] via-[#2c1708] to-[#1e0f05] hover:from-[#2c1708] hover:to-black text-[#fffaf2] font-['Outfit',sans-serif] font-extrabold text-base tracking-tight shadow-[0_12px_26px_-8px_rgba(44,23,8,0.48),inset_0_1px_1px_rgba(255,255,255,0.24)] active:scale-[0.98] transition-all duration-200 cursor-pointer border border-[#c7a77b]/45 inline-flex items-center justify-center gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#593e28]"
            >
              <FolderPlus className="h-5 w-5" />
              <span>Create your folder</span>
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic(15);
                setIsViewFolderOpen(true);
              }}
              className="w-full py-3 px-6 rounded-2xl bg-white/80 hover:bg-white text-[#2c1708] font-['Outfit',sans-serif] font-extrabold text-sm sm:text-[15px] tracking-tight shadow-[0_8px_20px_-6px_rgba(65,42,18,0.22)] active:scale-[0.98] transition-all duration-200 cursor-pointer border border-[#a68d6a]/40 inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#593e28]"
            >
              <FolderOpen className="h-4 w-4" />
              <span>View your folder</span>
            </button>
          </div>
        </motion.div>

        {/* Quiet Footer Link */}
        <footer className="mt-5 flex items-center justify-center gap-2.5 text-[11px] font-semibold text-[#6d5138]/85">
          <span>FT.3hree · Shiv Kumar</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={handleOpenAdmin}
            className="hover:text-[#241407] underline-offset-2 hover:underline cursor-pointer transition-colors"
          >
            Vault Admin
          </button>
        </footer>
      </main>

      {/* Bottom-Right Circular "Pay" Icon Button (opens Donate Now & Supporter Feed) */}
      <button
        type="button"
        onClick={handleOpenDonateModal}
        aria-label="Open Payment Section (Donate Now & Supporters)"
        title="Pay / Support Creator"
        className="fixed bottom-5 right-5 z-40 h-14 w-14 rounded-full bg-gradient-to-br from-[#3a2210] via-[#2c1708] to-[#1a0c04] hover:from-[#2c1708] hover:to-black text-[#fffaf2] border border-[#d6b78b]/55 shadow-[0_14px_30px_-6px_rgba(44,23,8,0.55),inset_0_1px_1px_rgba(255,255,255,0.28)] flex flex-col items-center justify-center gap-0.5 cursor-pointer active:scale-95 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#593e28] focus-visible:ring-offset-2 focus-visible:ring-offset-[#e6d5b7]"
      >
        <IndianRupee className="h-4 w-4 stroke-[2.5]" />
        <span className="font-['Outfit',sans-serif] font-extrabold text-[10px] leading-none tracking-wide">
          Pay
        </span>
      </button>

      {/* Create Cloud Folder Wizard (2 Simple Steps -> Auto Opens Folder) */}
      {isCreateWizardOpen && (
        <CreateFolderWizard
          onClose={() => setIsCreateWizardOpen(false)}
          onFolderCreated={() => {}}
          onOpenFolder={handleOpenFolder}
        />
      )}

      {/* View Your Folder Search Modal (Smart Similar-Name Search -> Password Gate) */}
      {isViewFolderOpen && (
        <ViewFolderModal
          onClose={() => setIsViewFolderOpen(false)}
          onSelectFolder={(folder) => {
            setIsViewFolderOpen(false);
            handleOpenFolder(folder.slug || folder.id);
          }}
        />
      )}

      {/* Password-Protected Folder Explorer Modal */}
      {activeFolderId && (
        <FolderExplorerModal
          folderId={activeFolderId}
          onClose={handleCloseFolder}
          onFolderChanged={() => {}}
          getShareUrl={getShareUrl}
        />
      )}

      {/* Discreet Vault Admin Console */}
      {isAdminModalOpen && (
        <VaultAdminModal
          onClose={handleCloseAdmin}
          onDirectoryChanged={() => {}}
        />
      )}

      {/* Two-Feature Payment Section Modal (Donate Now + Supporter Feed) */}
      {isDonateModalOpen && (
        <PaymentSectionModal
          isClosing={isDonateModalClosing}
          isDesktopDevice={isDesktopDevice}
          onClose={handleCloseDonateModal}
          onDonationCompleted={handleConfirmContribution}
          triggerHaptic={triggerHaptic}
        />
      )}

      {/* Celebratory Thank-You Confirmation Popup + Optional Donor Profile Submission */}
      {showDonationThankYou && (
        <div
          onClick={handleCloseThankYou}
          className={`fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/45 backdrop-blur-md overflow-y-auto ${
            isDonationThankYouClosing ? 'animate-contact-backdrop-close' : 'animate-contact-backdrop'
          }`}
          role="dialog"
          aria-modal="true"
          aria-label="Donation confirmation celebration"
        >
          <motion.div
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.94, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`liquid-glass-menu relative w-full max-w-[390px] max-h-[92vh] overflow-y-auto rounded-[28px] px-5 py-5 sm:px-6 sm:py-5 shadow-[0_24px_50px_-12px_rgba(95,70,40,0.38)] flex flex-col items-center text-center ${
              isDonationThankYouClosing ? 'animate-contact-modal-close' : 'animate-contact-modal'
            }`}
          >
            <div className="glass-glow-rim" aria-hidden="true" />
            <DonationCelebration
              amount={completedDonationAmount}
              upiId={UPI_ID}
              onClose={handleCloseThankYou}
            />
          </motion.div>
        </div>
      )}
    </div>
  );
}
