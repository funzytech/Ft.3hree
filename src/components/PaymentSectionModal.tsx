import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { motion } from 'framer-motion';
import { collection, limit, onSnapshot, query, Timestamp, where } from 'firebase/firestore';
import { Check, Copy, Heart, Users, X } from 'lucide-react';
import {
  db,
  DONATION_SUPPORTERS_COLLECTION,
  handleFirestoreError,
  OperationType,
  SupporterVerificationStatus,
} from '../firebase';
import { SupporterFeedItem } from './DonationActivityCarousel';
import { AnimatedBrokenHeart } from './AnimatedBrokenHeart';
import { TopProgressBar } from './TopProgressBar';

const UPI_ID = 'FT.3hree@okaxis';
const PAYEE_NAME = 'Shiv%20Kumar';
const PRESET_AMOUNTS = [10, 20, 50, 100, 200, 500];

interface PaymentSectionModalProps {
  isClosing: boolean;
  isDesktopDevice: boolean;
  initialFeature?: 'donate' | 'supporters';
  onClose: () => void;
  onDonationCompleted: (amount: number | null) => void;
  triggerHaptic: (pattern?: number | number[]) => void;
}

export const PaymentSectionModal: React.FC<PaymentSectionModalProps> = ({
  isClosing,
  isDesktopDevice,
  initialFeature = 'donate',
  onClose,
  onDonationCompleted,
  triggerHaptic,
}) => {
  const [activeFeature, setActiveFeature] = useState<'donate' | 'supporters'>(initialFeature);
  const [donationAmountType, setDonationAmountType] = useState<'preset' | 'any'>('any');
  const [selectedPresetAmount, setSelectedPresetAmount] = useState<number | null>(null);
  const [customDonationAmount, setCustomDonationAmount] = useState<string>('');
  const [hasInteractedWithAmount, setHasInteractedWithAmount] = useState<boolean>(false);

  const [donationQrDataUrl, setDonationQrDataUrl] = useState<string>('');
  const [prevQrDataUrl, setPrevQrDataUrl] = useState<string>('');
  const [qrTransitionId, setQrTransitionId] = useState<number>(0);
  const [copiedUpiId, setCopiedUpiId] = useState<boolean>(false);

  const [supporters, setSupporters] = useState<SupporterFeedItem[]>([]);
  const [loadingSupporters, setLoadingSupporters] = useState<boolean>(true);

  const copiedUpiIdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevDonationAmountRef = useRef<number | null | undefined>(undefined);
  const qrDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const donationQrRef = useRef<string>('');

  // Dynamic Donation Amount Calculations
  const parsedCustomAmount = customDonationAmount.trim() ? parseInt(customDonationAmount, 10) : 0;
  const activeDonationAmount: number | null =
    donationAmountType === 'preset' && selectedPresetAmount
      ? selectedPresetAmount
      : parsedCustomAmount > 0
      ? parsedCustomAmount
      : null;

  const currentDonationUpiUri = activeDonationAmount
    ? `upi://pay?pa=${UPI_ID}&pn=${PAYEE_NAME}&am=${activeDonationAmount}&cu=INR`
    : `upi://pay?pa=${UPI_ID}&pn=${PAYEE_NAME}&cu=INR`;

  // Preloaded QR code generation with smooth 0.5s mix/blend cross-fade
  useEffect(() => {
    if (activeFeature !== 'donate') return;

    if (prevDonationAmountRef.current === activeDonationAmount && donationQrRef.current) {
      return;
    }

    if (qrDebounceTimerRef.current) {
      clearTimeout(qrDebounceTimerRef.current);
    }

    let isMounted = true;
    qrDebounceTimerRef.current = setTimeout(() => {
      prevDonationAmountRef.current = activeDonationAmount;
      QRCode.toDataURL(currentDonationUpiUri, {
        width: 520,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#ffffff' },
      })
        .then((url) => {
          if (!isMounted) return;
          const preloadImg = new Image();
          const commitSwap = () => {
            if (!isMounted) return;
            if (donationQrRef.current && donationQrRef.current !== url) {
              setPrevQrDataUrl(donationQrRef.current);
              setQrTransitionId((id) => id + 1);
            }
            donationQrRef.current = url;
            setDonationQrDataUrl(url);
          };
          preloadImg.onload = commitSwap;
          preloadImg.onerror = commitSwap;
          preloadImg.src = url;
        })
        .catch(() => {});
    }, 60);

    return () => {
      isMounted = false;
      if (qrDebounceTimerRef.current) {
        clearTimeout(qrDebounceTimerRef.current);
      }
    };
  }, [activeDonationAmount, currentDonationUpiUri, activeFeature]);

  // Real-time Supporter Feed via Firestore onSnapshot
  useEffect(() => {
    const q = query(
      collection(db, DONATION_SUPPORTERS_COLLECTION),
      where('verificationStatus', '==', 'verified'),
      where('publicConsent', '==', true),
      limit(30)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const liveItems: SupporterFeedItem[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          if (data?.verificationStatus !== 'verified' || data?.publicConsent !== true) {
            return;
          }
          const donorName = typeof data?.donorName === 'string' ? data.donorName.trim() : '';
          const donorAvatar = typeof data?.donorAvatar === 'string' ? data.donorAvatar.trim() : '';
          const amount = typeof data?.amount === 'number' && Number.isFinite(data.amount) ? data.amount : 0;
          const verificationStatus: SupporterVerificationStatus = 'verified';

          let createdAtMs = Date.now();
          if (data?.createdAt instanceof Timestamp) {
            createdAtMs = data.createdAt.toMillis();
          } else if (data?.createdAt && typeof data.createdAt.seconds === 'number') {
            createdAtMs = data.createdAt.seconds * 1000;
          }

          if (donorName && donorAvatar) {
            liveItems.push({
              id: docSnap.id,
              donorName,
              donorAvatar,
              amount,
              verificationStatus,
              createdAtMs,
            });
          }
        });
        liveItems.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setSupporters(liveItems);
        setLoadingSupporters(false);
      },
      (error) => {
        setLoadingSupporters(false);
        try {
          handleFirestoreError(error, OperationType.LIST, DONATION_SUPPORTERS_COLLECTION);
        } catch {}
      }
    );

    return () => unsubscribe();
  }, []);

  // Silent Screenshot Protection while Pay QR is open
  useEffect(() => {
    if (isClosing || activeFeature !== 'donate') {
      document.body.classList.remove('donate-protection-active');
      return;
    }

    document.body.classList.add('donate-protection-active');
    const handleCaptureKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'PrintScreen' ||
        e.code === 'PrintScreen' ||
        ((e.metaKey || e.ctrlKey) &&
          e.shiftKey &&
          (e.key === 's' || e.key === 'S' || e.key === '3' || e.key === '4' || e.key === '5'))
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const handleContextMenu = (e: MouseEvent) => e.preventDefault();

    window.addEventListener('keydown', handleCaptureKeyDown, true);
    document.addEventListener('contextmenu', handleContextMenu, true);
    return () => {
      document.body.classList.remove('donate-protection-active');
      window.removeEventListener('keydown', handleCaptureKeyDown, true);
      document.removeEventListener('contextmenu', handleContextMenu, true);
    };
  }, [isClosing, activeFeature]);

  const handleSelectPresetAmount = (amt: number) => {
    triggerHaptic(12);
    setHasInteractedWithAmount(true);
    setSelectedPresetAmount(amt);
    setCustomDonationAmount('');
    setDonationAmountType('preset');
  };

  const handleCustomAmountChange = (raw: string) => {
    const sanitized = raw.replace(/[^0-9]/g, '');
    setHasInteractedWithAmount(true);
    setCustomDonationAmount(sanitized);
    setSelectedPresetAmount(null);
    setDonationAmountType('any');
  };

  const handleCopyUpiId = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    triggerHaptic(15);
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(UPI_ID).catch(() => {});
    }
    setCopiedUpiId(true);
    if (copiedUpiIdTimerRef.current) clearTimeout(copiedUpiIdTimerRef.current);
    copiedUpiIdTimerRef.current = setTimeout(() => setCopiedUpiId(false), 1800);
  };

  const handlePayNow = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    triggerHaptic(20);
    if (donationAmountType === 'any' && customDonationAmount.trim()) {
      const parsed = parseInt(customDonationAmount, 10);
      if (isNaN(parsed) || parsed <= 0) return;
    }
    try {
      window.location.href = currentDonationUpiUri;
    } catch {}
  };

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className={`fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/45 backdrop-blur-md overflow-y-auto select-none ${
        isClosing ? 'animate-contact-backdrop-close' : 'animate-contact-backdrop'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-section-heading"
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={isClosing ? false : { opacity: 0, scale: 0.94, y: 18 }}
        animate={
          isClosing
            ? { opacity: 0, scale: 0.92, y: 20 }
            : { opacity: 1, scale: 1, y: 0 }
        }
        transition={{ type: 'spring', stiffness: 380, damping: 28 }}
        className={`liquid-glass-menu donate-protected-content relative w-full max-w-[400px] max-h-[92vh] overflow-y-auto overflow-x-hidden rounded-[24px] p-4 shadow-[0_24px_50px_-12px_rgba(95,70,40,0.38)] flex flex-col gap-2.5 ${
          isClosing ? 'animate-about-modal-close' : 'animate-contact-modal'
        }`}
      >
        <TopProgressBar active={loadingSupporters || (activeFeature === 'donate' && !donationQrDataUrl)} />
        <div className="glass-glow-rim" aria-hidden="true" />

        {/* Header */}
        <div className="flex items-center justify-between pb-1.5 border-b border-[#a68d6a]/25 shrink-0">
          <div className="flex items-center gap-2">
            <AnimatedBrokenHeart className="w-6 h-6 -my-1" />
            <div className="text-left">
              <h3
                id="payment-section-heading"
                className="font-['Outfit',sans-serif] font-black text-sm sm:text-base text-[#261508] leading-tight"
              >
                Support FT.3hree
              </h3>
              <p className="text-[10px] text-[#7d644d] font-semibold leading-none">
                Donate Now · Shiv Kumar
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              triggerHaptic(12);
              onClose();
            }}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-white/75 hover:bg-white text-[#4a321f] transition-all cursor-pointer shadow-xs border border-white/80 shrink-0"
            aria-label="Close"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Two-Feature Switcher: 1. Donate Now | 2. Supporter Feed */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/60 border border-[#a68d6a]/25">
          <button
            type="button"
            onClick={() => {
              triggerHaptic(10);
              setActiveFeature('donate');
            }}
            className={`py-1.5 px-2.5 rounded-lg text-xs font-extrabold font-['Outfit',sans-serif] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              activeFeature === 'donate'
                ? 'bg-[#2c1708] text-[#fffaf2]'
                : 'text-[#593e28] hover:text-[#241407]'
            }`}
          >
            <Heart className="h-3.5 w-3.5" />
            Donate Now
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic(10);
              setActiveFeature('supporters');
            }}
            className={`py-1.5 px-2.5 rounded-lg text-xs font-extrabold font-['Outfit',sans-serif] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer tabular-nums ${
              activeFeature === 'supporters'
                ? 'bg-[#2c1708] text-[#fffaf2]'
                : 'text-[#593e28] hover:text-[#241407]'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Supporters ({supporters.length})
          </button>
        </div>

        {/* FEATURE 1: DONATE NOW (UPI QR & Presets) */}
        {activeFeature === 'donate' && (
          <div className="flex flex-col gap-2">
            {/* Presets */}
            <div className="flex flex-col gap-1 text-left">
              <span className="text-[9px] font-black uppercase tracking-wider text-[#7d644d]">
                Amount Selection
              </span>
              <div className="grid grid-cols-6 gap-1">
                {PRESET_AMOUNTS.map((amt) => {
                  const isSelected = donationAmountType === 'preset' && selectedPresetAmount === amt;
                  return (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => handleSelectPresetAmount(amt)}
                      className={`py-1 px-0.5 rounded-lg text-xs font-bold font-['Outfit',sans-serif] tabular-nums transition-all duration-200 cursor-pointer border ${
                        isSelected
                          ? 'bg-[#2c1708] text-white border-black shadow-xs scale-102 ring-1 ring-amber-400/50'
                          : 'bg-white/75 hover:bg-white text-[#382312] border-white/90'
                      }`}
                    >
                      ₹{amt}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Any Amount */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(12);
                  setDonationAmountType('any');
                  setSelectedPresetAmount(null);
                  setCustomDonationAmount('');
                }}
                className={`py-1.5 px-2 rounded-lg text-[10.5px] font-extrabold font-['Outfit',sans-serif] transition-all cursor-pointer border shrink-0 whitespace-nowrap ${
                  donationAmountType === 'any'
                    ? 'bg-[#2c1708] text-white border-black ring-1 ring-amber-400/50'
                    : 'bg-white/75 hover:bg-white text-[#382312] border-white/90'
                }`}
              >
                Any Amount
              </button>
              <div className="relative flex-1 flex items-center">
                <span className="absolute left-2.5 text-xs font-black text-[#5c3e21]">₹</span>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="Enter custom amount"
                  value={customDonationAmount}
                  onFocus={() => {
                    setDonationAmountType('any');
                    setSelectedPresetAmount(null);
                  }}
                  onChange={(e) => handleCustomAmountChange(e.target.value)}
                  className="w-full pl-6 pr-2.5 py-1.5 rounded-lg bg-white/90 border border-white/95 text-xs font-bold tabular-nums text-[#261508] placeholder-[#9c8269] focus:outline-none focus:ring-1 focus:ring-amber-500/50"
                />
              </div>
            </div>

            {/* Crisp #000/#fff QR Code */}
            <div
              className={`relative w-full ${
                isDesktopDevice ? 'max-w-[235px]' : 'max-w-[215px]'
              } aspect-square mx-auto flex items-center justify-center p-2 bg-white rounded-2xl border border-[#a68d6a]/25 shadow-xs shrink-0 overflow-hidden`}
            >
              {prevQrDataUrl && prevQrDataUrl !== donationQrDataUrl && (
                <motion.img
                  key={`prev-${qrTransitionId}`}
                  src={prevQrDataUrl}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  onContextMenu={(e) => e.preventDefault()}
                  initial={{ opacity: 1, scale: 1 }}
                  animate={{ opacity: 0, scale: 0.965 }}
                  transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute inset-2 w-[calc(100%-16px)] h-[calc(100%-16px)] object-contain rounded-lg select-none pointer-events-none"
                />
              )}

              {donationQrDataUrl ? (
                <motion.img
                  key={`curr-${qrTransitionId}-${donationQrDataUrl.slice(-16)}`}
                  id="donation-qr-image"
                  src={donationQrDataUrl}
                  alt="Payment QR Code"
                  draggable={false}
                  onContextMenu={(e) => e.preventDefault()}
                  initial={prevQrDataUrl ? { opacity: 0, scale: 1.035 } : { opacity: 1, scale: 1 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: prevQrDataUrl ? 0.5 : 0, ease: [0.22, 1, 0.36, 1] }}
                  onAnimationComplete={() => {
                    if (prevQrDataUrl) setPrevQrDataUrl('');
                  }}
                  className="relative z-10 w-full h-full object-contain rounded-lg select-none block"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2 px-4">
                  <div className="w-full max-w-[140px] h-[3px] rounded-full overflow-hidden bg-[#a68d6a]/25">
                    <div className="yt-top-loader-bar h-full w-full" />
                  </div>
                  <span className="text-[11px] font-semibold text-[#6d5138]">Preparing QR code...</span>
                </div>
              )}
            </div>

            {/* Real UPI ID */}
            <div className="flex items-center justify-center gap-2 py-1 px-3 rounded-xl bg-[#241306]/90 backdrop-blur-md border border-[#8a6844]/40 shadow-xs self-center">
              <span className="text-[11px] font-bold font-mono tracking-tight text-[#fdf9f3] select-all">
                {UPI_ID}
              </span>
              <button
                type="button"
                onClick={handleCopyUpiId}
                aria-label="Copy UPI ID"
                className={`p-1 rounded-lg transition-colors cursor-pointer flex items-center justify-center ${
                  copiedUpiId ? 'text-emerald-400 bg-emerald-900/50' : 'text-amber-200/80 hover:text-white'
                }`}
              >
                {copiedUpiId ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </div>

            <p className="text-[10px] font-bold text-[#6d5138] text-center tracking-tight">
              Please scan the QR code manually. Do not screenshot.
            </p>

            <div className="flex flex-col gap-1.5 pt-0.5">
              {!isDesktopDevice && (
                <button
                  type="button"
                  onClick={handlePayNow}
                  className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#2c1708] via-[#45270f] to-[#2c1708] text-white font-['Outfit',sans-serif] font-black text-xs sm:text-sm shadow-md active:scale-95 transition-all text-center cursor-pointer border border-[#8c6b4b]/40 md:hidden"
                >
                  Pay via UPI
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  triggerHaptic(18);
                  onDonationCompleted(activeDonationAmount);
                }}
                className={`w-full py-2 px-4 rounded-xl font-['Outfit',sans-serif] font-black text-xs shadow-2xs active:scale-95 transition-all text-center cursor-pointer border bg-white/85 hover:bg-white text-[#2c1708] border-[#a68d6a]/40 ${
                  hasInteractedWithAmount ? 'animate-donation-heartbeat shadow-md' : ''
                }`}
              >
                I've Completed My Donation
              </button>
            </div>
          </div>
        )}

        {/* FEATURE 2: SUPPORTER FEED (Real-Time Firestore Live Activity) */}
        {activeFeature === 'supporters' && (
          <div className="flex flex-col gap-2.5 py-1 text-left h-[412px]">
            <div className="flex items-center justify-between shrink-0">
              <span className="text-xs font-extrabold text-[#241407]">Live Supporter Wall</span>
              <span className="text-[10.5px] font-semibold text-[#6d5138]">Real-time sync</span>
            </div>

            {loadingSupporters ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs font-semibold text-[#6d5138]">
                <div className="w-36 h-[3px] rounded-full overflow-hidden bg-[#a68d6a]/25">
                  <div className="yt-top-loader-bar h-full w-full" />
                </div>
                <span>Loading verified supporters...</span>
              </div>
            ) : supporters.length === 0 ? (
              <div className="flex-1 rounded-2xl bg-white/65 border border-white/85 p-5 text-center flex flex-col items-center justify-center gap-2">
                <Users className="h-6 w-6 text-[#6d5138]" />
                <p className="text-xs font-bold text-[#241407]">No verified supporters listed yet</p>
                <p className="text-[11px] font-medium text-[#6d5138]">
                  Submit a donation application — approved supporters appear live across all devices.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveFeature('donate')}
                  className="mt-1 py-1.5 px-4 rounded-xl bg-[#2c1708] text-[#fffaf2] text-xs font-bold cursor-pointer"
                >
                  Donate Now
                </button>
              </div>
            ) : (
              <div
                onWheel={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
                className="flex-1 min-h-0 flex flex-col gap-2 overflow-y-auto overscroll-contain pr-1"
              >
                {supporters.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-2xl bg-white/80 border border-white/95 px-3.5 py-2.5 flex items-center gap-3 shadow-2xs shrink-0"
                  >
                    <div className="relative h-10 w-10 shrink-0 rounded-full p-[1.5px] bg-gradient-to-br from-white via-[#f3e5cd] to-[#b8976b]">
                      <img
                        src={item.donorAvatar}
                        alt={item.donorName}
                        className="h-full w-full rounded-full object-cover object-center bg-[#f4ead9]"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-['Outfit',sans-serif] font-extrabold text-xs sm:text-sm text-[#241407]">
                        {item.donorName}
                      </p>
                      <span className="text-[10.5px] font-semibold text-[#75583d]">
                        {item.verificationStatus === 'verified' ? 'Verified supporter' : 'Recent supporter'}
                      </span>
                    </div>
                    <div className="shrink-0 font-['Outfit',sans-serif] font-black text-sm text-[#261508] tabular-nums">
                      {item.amount > 0 ? `₹${item.amount.toLocaleString('en-IN')}` : 'Donated'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
};
