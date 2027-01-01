'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * The `h1` of a product listing, which takes the focus when the buyer moves to another page of the
 * same listing (issue #2876), so that keyboard and screen reader users start at the new products
 * and not at the control they left below them.
 *
 * Only a change of page moves it. `listing` is the listing's address without its page: a change of
 * sorting, page size, view or filter gives another one, and the focus stays on the control in use.
 * Nor does the browser's own back or forward, which returns the buyer to where they were in the list:
 * the focus stays there too.
 */
export function ListingHeading(props: {
  /** The listing's address without `page`. */
  listing: string;
  /** The page shown; `undefined` on a listing without page numbers. */
  page: number | undefined;
  children: ReactNode;
}): ReactNode {
  const { listing, page } = props;
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef({ listing, page });
  // The address the browser's back or forward went to; it says so before the router renders it.
  const restored = useRef<string | null>(null);

  useEffect(() => {
    const onPopState = (): void => {
      restored.current = window.location.href;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const before = shown.current;
    const byHistory = restored.current === window.location.href;
    shown.current = { listing, page };
    restored.current = null;
    if (before.listing !== listing || before.page === page) return;
    if (before.page === undefined || page === undefined || heading.current === null || byHistory) return;
    // Set here and not in the markup: until then the heading is a plain one.
    heading.current.tabIndex = -1;
    heading.current.focus({ preventScroll: true });
  }, [listing, page]);

  return <h1 ref={heading}>{props.children}</h1>;
}
