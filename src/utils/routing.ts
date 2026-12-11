export const DEFAULT_PUBLIC_ORIGIN = 'https://funzytech.github.io/1-1';

export const RESERVED_APP_ROUTES = new Set([
  'new-folder',
  'view-folder',
  'pay',
  'donate',
  'admin',
  'api',
  'assets',
  'ft-3',
  'vault',
  'folder',
  'thanks',
  'index',
  '404',
]);

export function getBasePath(): string {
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
    if (segs.length > 0 && !RESERVED_APP_ROUTES.has(segs[0].toLowerCase())) {
      return `/${segs[0]}`;
    }
  }
  return '';
}

export function getProductionSiteOrigin(): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host.endsWith('.github.io')) {
      const base = getBasePath();
      return `${window.location.origin}${base}`.replace(/\/+$/, '');
    }
    const metaEl = document.querySelector('meta[name="app-public-url"]');
    const configured = (metaEl?.getAttribute('content') || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(configured)) {
      return configured;
    }
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

export function getProductionFolderShareUrl(slugOrId: string): string {
  const cleanSlug = String(slugOrId || '').trim();
  const base = getProductionSiteOrigin();
  return `${base}/${encodeURIComponent(cleanSlug)}`;
}
