'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslator } from '../lib/i18n/translation-overrides';
import { reloadOnUpdate } from '../lib/pwa/reload-on-update';

/**
 * Registers the storefront service worker (feature 046) and surfaces a
 * non-blocking "new version available" prompt when an updated SW is waiting
 * (FR-027/028). Mounted from the root layout.
 *
 * The registration is fire-and-forget — failures (HTTPS required in production,
 * browser without SW support) degrade silently to a non-PWA experience.
 *
 * Update flow: the SW does NOT `skipWaiting` on its own; when a new worker
 * reaches the `waiting` state we show the prompt, and only on the user's click
 * do we post `pwa:skip-waiting` and reload — so an update never discards
 * in-progress work mid-task (FR-028). The first worker a browser gets takes the
 * page over without a reload (`reloadOnUpdate`).
 */
export function PwaRegister({ locale }: { locale: string }): React.ReactElement | null {
  const t = useTranslator(locale);
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const accepted = useRef(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    return reloadOnUpdate(navigator.serviceWorker, () => window.location.reload(), () => accepted.current);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV === 'development') return;

    const version = process.env['NEXT_PUBLIC_BUILD_ID'] ?? 'v1';

    navigator.serviceWorker
      .register(`/service-worker.js?v=${encodeURIComponent(version)}`)
      .then((registration) => {
        if (registration.waiting) setWaiting(registration.waiting);
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              setWaiting(registration.waiting);
            }
          });
        });
      })
      .catch(() => {
        // Swallow — the user gets the non-PWA experience.
      });
  }, []);

  if (!waiting) return null;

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
          waiting.postMessage({ type: 'pwa:skip-waiting' });
        }}
      >
        {t('chrome.pwa.update.reload')}
      </button>
    </div>
  );
}
