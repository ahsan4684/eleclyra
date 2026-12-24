/** Offline app support: service worker registration (production builds only) and the "Install app" prompt. */

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function canInstall(): boolean {
  return deferred !== null;
}

export function onInstallChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export async function promptInstall(): Promise<void> {
  const event = deferred;
  if (!event) return;
  deferred = null;
  await event.prompt();
  await event.userChoice;
  notify();
}

/** Call once at startup. Does nothing under the dev server, where a cache would hide source changes. */
export function setupPwa(enabled: boolean = import.meta.env.PROD): void {
  if (!enabled || typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
  const base = import.meta.env.BASE_URL;
  const add = (rel: string, href: string) => {
    const link = window.document.createElement('link');
    link.rel = rel;
    link.href = base + href;
    window.document.head.appendChild(link);
  };
  add('manifest', 'manifest.webmanifest');
  add('apple-touch-icon', 'apple-touch-icon.png');
  if (!('serviceWorker' in navigator)) return;
  const register = () => {
    navigator.serviceWorker.register(`${base}sw.js`, { updateViaCache: 'none' }).catch(() => {
      // offline support is optional: blocked storage or an insecure origin just means no cache
    });
  };
  if (window.document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
