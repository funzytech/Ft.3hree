import React, { useEffect, useState } from 'react';

type Listener = (count: number, label: string) => void;

let activeLoadCount = 0;
let currentLoadLabel = '';
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) {
    listener(activeLoadCount, currentLoadLabel);
  }
}

export function beginGlobalLoad(label = 'Loading...'): () => void {
  activeLoadCount += 1;
  currentLoadLabel = label;
  emit();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeLoadCount = Math.max(0, activeLoadCount - 1);
    if (activeLoadCount === 0) {
      currentLoadLabel = '';
    }
    emit();
  };
}

export function useGlobalLoadingState(): { isLoading: boolean; label: string } {
  const [state, setState] = useState<{ isLoading: boolean; label: string }>({
    isLoading: activeLoadCount > 0,
    label: currentLoadLabel,
  });

  useEffect(() => {
    const onUpdate: Listener = (count, label) => {
      setState({ isLoading: count > 0, label });
    };
    listeners.add(onUpdate);
    onUpdate(activeLoadCount, currentLoadLabel);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  return state;
}

/**
 * Lightweight YouTube-style top horizontal progress indicator.
 * Pure CSS animation using existing warm espresso & parchment gold palette.
 */
export const TopProgressBar: React.FC<{ active?: boolean; fixed?: boolean; className?: string }> = ({
  active,
  fixed = false,
  className = '',
}) => {
  const { isLoading } = useGlobalLoadingState();
  const visible = typeof active === 'boolean' ? active : isLoading;

  if (!visible) return null;

  return (
    <div
      role="progressbar"
      aria-busy="true"
      aria-label="Loading content"
      className={`${
        fixed ? 'fixed top-0 left-0 right-0 z-[9999]' : 'absolute top-0 left-0 right-0 z-30'
      } h-[3px] w-full overflow-hidden bg-[#a68d6a]/20 pointer-events-none ${className}`}
    >
      <div className="yt-top-loader-bar h-full w-full" />
    </div>
  );
};
