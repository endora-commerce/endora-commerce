'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { languageOfPath } from '../lib/i18n/locale-path';
import { useUrlLanguageState } from '../lib/i18n/localized-link';

/**
 * Loads the page anew when a navigation inside the shop ends in another language, as a link to a
 * content page that exists only in that one does (issue #3211). The header, the footer and the
 * language of the document are rendered once per load, and would stay in the former language.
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
    const language = pathname === null ? undefined : languageOfPath(pathname, state);
    if (language !== undefined && language !== state.current) window.location.reload();
  }, [pathname, state]);
  return null;
}
