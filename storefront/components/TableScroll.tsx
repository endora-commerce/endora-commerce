'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * The frame round a table that can be wider than the screen: the table scrolls sideways inside it,
 * so the last column, where the actions are, is reachable on a phone. The page itself never scrolls
 * sideways there (`html, body { overflow-x: hidden }` in `globals.css`).
 *
 * While the table fits, the frame is a plain box: no tab stop and no landmark. Once it does not, the
 * frame is a named region that takes the focus, so the arrow keys scroll it (WCAG 2.1.1) and a screen
 * reader says what it holds. Without JavaScript the table still scrolls.
 */
export function TableScroll({ label, children }: { label: string; children: ReactNode }): ReactNode {
  const frame = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = (): void => setScrolls(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={frame} className="table-scroll" {...(scrolls ? { role: 'region', 'aria-label': label, tabIndex: 0 } : {})}>
      {children}
    </div>
  );
}
