'use client';

import { useLayoutEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Opens at the top the page a submitted form leads to (issue #3524).
 *
 * Next.js scrolls to the top in the navigation its redirect boundary makes. When a server action
 * redirects to a page under another layout, the answer replaces the form's page first, the boundary
 * goes with it, and that navigation never runs: the new page stays as far down as the form was.
 *
 * Going back or forward is left to the browser, which returns to where the page was read, and an
 * address with a fragment to the element it names. A link's navigation scrolls by itself.
 */
export function ScrollTopAfterSubmit(): null {
  const pathname = usePathname();
  const shown = useRef(pathname);
  const submitted = useRef(false);

  useLayoutEffect(() => {
    const onSubmit = (): void => void (submitted.current = true);
    const onPopState = (): void => void (submitted.current = false);
    window.addEventListener('submit', onSubmit, true);
    window.addEventListener('popstate', onPopState, true);
    return () => {
      window.removeEventListener('submit', onSubmit, true);
      window.removeEventListener('popstate', onPopState, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (submitted.current && window.location.hash === '') window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    submitted.current = false;
  }, [pathname]);

  return null;
}
