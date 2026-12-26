'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { leavesLanguage } from '../lib/i18n/locale-path';
import { useUrlLanguageState } from '../lib/i18n/localized-link';

/**
 * Loads the page anew when a navigation inside the shop ends in another language (issue #3211). The
 * header, the footer and the language of the document are rendered once per load, and would stay in
 * the former language. A link known to lead into another language is not such a navigation
 * (`LocalizedLink`). Two are left:
 *
 * - Back and Forward: loaded before the router draws the page, so it is fetched and counted once.
 * - An address that redirects into another language, known only when the page is there. Then
 *   `PageViewTracker` leaves the page view to the load.
 *
 * Only after a navigation, never on the first render, so a load cannot cause another.
 */
export function ReloadOnLanguageChange(): null {
  const state = useUrlLanguageState();
  const pathname = usePathname();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    if (pathname !== null && leavesLanguage(pathname, state)) window.location.reload();
  }, [pathname, state]);
  useEffect(() => {
    const onPopState = (event: PopStateEvent): void => {
      if (!leavesLanguage(window.location.pathname, state)) return;
      event.stopImmediatePropagation();
      window.location.reload();
    };
    // Capture: ahead of the router's own listener.
    window.addEventListener('popstate', onPopState, true);
    return () => window.removeEventListener('popstate', onPopState, true);
  }, [state]);
  return null;
}
