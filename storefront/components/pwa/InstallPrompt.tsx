'use client';

import { useEffect, useState } from 'react';
import { useTranslator } from '../../lib/i18n/translation-overrides';

/**
 * Add-to-home-screen prompt (feature 046, US1). Captures the
 * `beforeinstallprompt` event and offers a single, dismissible install
 * pop-up. Renders nothing on browsers that do not fire the event (graceful
 * degradation — no broken install UI, US1 scenario 3). Dismissing it (the "X"
 * or "Not now") suppresses the pop-up for 30 days, persisted in localStorage,
 * so it does not reappear on every navigation.
 *
 * Presented as a floating card pop-up consistent with the Storefront design
 * system (surface/line tokens, `shadow-lg`, the shared `b2b-cta` atom and the
 * `b2b-route-fade` entrance) instead of a full-width top bar. The card is
 * anchored to the bottom-right on desktop and sits above the mobile tab bar on
 * phones (`--m-tabbar-h` + safe-area inset), so it never covers fixed chrome.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'b2b:pwa:install-dismissed';
/** Suppress the prompt for 30 days after the user dismisses it (US1). */
const DISMISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * True while a previous dismissal is still within its 30-day window. The stored
 * value is the dismissal's expiry epoch (ms); a legacy `'1'` parses below the
 * current time and is treated as expired, so such users simply get one more
 * chance to dismiss for 30 days.
 */
function isDismissActive(): boolean {
  try {
    const expiry = Number(window.localStorage.getItem(DISMISS_KEY));
    return Number.isFinite(expiry) && expiry > Date.now();
  } catch {
    return false;
  }
}

/**
 * @param locale The page's locale, from the root layout — the copy is the
 *   catalogue's `chrome.pwa.install.*` in it (issue #85).
 */
export function InstallPrompt({ locale }: { locale: string }): React.ReactElement | null {
  const t = useTranslator(locale);
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isDismissActive()) return;

    const handler = (event: Event) => {
      event.preventDefault();
      // Re-check at fire time: the browser can re-emit the event after the user
      // dismissed it during this session (e.g. on navigation), so honour the
      // 30-day window here too instead of re-showing the pop-up.
      if (isDismissActive()) return;
      setDeferred(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  if (!deferred) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(DISMISS_KEY, String(Date.now() + DISMISS_TTL_MS));
    } catch {
      // Storage unavailable (private mode quota): still hide for this session.
    }
    setDeferred(null);
  };

  const install = async () => {
    await deferred.prompt();
    await deferred.userChoice;
    setDeferred(null);
  };

  return (
    // Fixed full-width wrapper centres the card horizontally with flex so the
    // `b2b-route-fade` entrance (which animates `transform`) can't clobber the
    // centering the way a `-translate-x-1/2` would. Anchored to the top so it
    // doesn't collide with bottom-pinned cookie-consent banners.
    <div
      className="fixed inset-x-0 z-50 flex justify-center px-[16px]"
      style={{ top: 'calc(var(--m-safe-top, 0px) + 16px)' }}
    >
      <div
        role="dialog"
        aria-modal="false"
        aria-label={t('chrome.pwa.install.title')}
        aria-live="polite"
        data-testid="pwa-install-prompt"
        className="b2b-route-fade relative flex w-full gap-[14px] rounded-lg border border-line bg-surface p-[18px] shadow-lg sm:w-[420px]"
      >
        <button
          type="button"
          onClick={dismiss}
          aria-label={t('chrome.pwa.install.close')}
          className="absolute right-[8px] top-[8px] inline-flex size-[28px] items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-alt hover:text-fg"
        >
          <CloseIcon />
        </button>

        <span
          aria-hidden="true"
          className="mt-[2px] inline-flex size-[40px] shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent"
        >
          <InstallIcon />
        </span>

        <div className="min-w-0 pr-[20px]">
          <p className="text-[14px] font-semibold text-fg">{t('chrome.pwa.install.title')}</p>
          <p className="mt-[4px] text-[13px] leading-[1.45] text-muted">{t('chrome.pwa.install.body')}</p>
          <div className="mt-[14px] flex items-center gap-[10px]">
            <button type="button" className="b2b-cta" onClick={() => void install()}>
              {t('chrome.pwa.install.install')}
            </button>
            <button type="button" className="btn btn--outline" onClick={dismiss}>
              {t('chrome.pwa.install.dismiss')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function InstallIcon(): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3v12" />
      <path d="m7 12 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}

function CloseIcon(): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}
