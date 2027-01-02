'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslator } from '../lib/i18n/translation-overrides';
import { reloadOnUpdate } from '../lib/pwa/reload-on-update';
import { workerRegistrationUrl, workerVersionOf } from '../lib/pwa/worker-version';

/**
 * Registers the storefront service worker (feature 046) under this build's version, and surfaces a
 * non-blocking "new version available" prompt when the page is behind the worker (FR-027/028, issue
 * #4017). Mounted from the root layout, which reads the version on the server (`buildVersion()`).
 *
 * The registration is fire-and-forget — failures (HTTPS required in production,
 * browser without SW support) degrade silently to a non-PWA experience.
 *
 * Update flow: each build registers the worker at its own address, so a deploy installs a new worker
 * on the first page of the new build. That page is already current, and the worker takes it over
 * silently. A tab still open on the build before is taken over too, and never reloaded: it keeps
 * working on the chunks the worker kept of its build, and the prompt offers the reload
 * (`reloadOnUpdate`). Behind a worker registered before the fix, whose pages reload on a takeover,
 * the new worker waits: a page behind the waiting worker offers the update, and only on the visitor's
 * click do we post `pwa:skip-waiting` and reload.
 */
export function PwaRegister({ locale, version }: { locale: string; version: string }): React.ReactElement | null {
  const t = useTranslator(locale);
  const [update, setUpdate] = useState<{ readonly waiting: ServiceWorker | null } | null>(null);
  const accepted = useRef(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    return reloadOnUpdate(navigator.serviceWorker, {
      version,
      reload: () => window.location.reload(),
      stale: () => setUpdate({ waiting: null }),
      accepted: () => accepted.current,
    });
  }, [version]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV === 'development') return;

    // A waiting worker of this page's own build needs nothing from the visitor: it takes over once
    // the tabs of the worker before it are closed.
    const offer = (worker: ServiceWorker | null) => {
      if (worker && workerVersionOf(worker.scriptURL) !== version) setUpdate({ waiting: worker });
    };

    navigator.serviceWorker
      .register(workerRegistrationUrl(version))
      .then((registration) => {
        offer(registration.waiting);
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              offer(registration.waiting);
            }
          });
        });
      })
      .catch(() => {
        // Swallow — the user gets the non-PWA experience.
      });
  }, [version]);

  if (!update) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b border-line bg-accent-soft px-[16px] py-[10px] text-[13px] text-accent"
      data-testid="pwa-update-banner"
    >
      <span>{t('chrome.pwa.update.available')}</span>
      <button
        type="button"
        className="ml-[12px] underline"
        onClick={() => {
          accepted.current = true;
          // A worker already in control: the reload is all that is left. A waiting one reloads the
          // page when it takes over (`reloadOnUpdate`).
          if (update.waiting) update.waiting.postMessage({ type: 'pwa:skip-waiting' });
          else window.location.reload();
        }}
      >
        {t('chrome.pwa.update.reload')}
      </button>
    </div>
  );
}
