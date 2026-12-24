'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/** Above this many links the button is drawn before the browser has measured the list, so it does not jump in. */
const LIKELY_TO_OVERFLOW = 8;

export interface TwoRowListProps {
  /** `li` elements, each holding one small button-like link. */
  children: ReactNode;
  count: number;
  showAll: string;
  showFewer: string;
}

/**
 * A wrapping list of links that shows its first two rows and a button for the rest. Every link is in
 * the HTML and in the tab order: a link the keyboard reaches below the second row opens the list.
 */
export function TwoRowList({ children, count, showAll, showFewer }: TwoRowListProps): ReactNode {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(count > LIKELY_TO_OVERFLOW);

  useEffect(() => {
    const element = list.current;
    if (!element || open) return;
    const observer = new ResizeObserver(() => setOverflows(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);

  return (
    <>
      <ul
        ref={list}
        id={id}
        onFocus={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          if (event.currentTarget.scrollTop > 0 || event.target.getBoundingClientRect().bottom > box.bottom + 4) setOpen(true);
        }}
        className={`-m-1 flex list-none flex-wrap gap-2 p-1 ${open ? '' : 'max-h-[80px] overflow-hidden max-md:max-h-[104px]'}`}
      >
        {children}
      </ul>
      {overflows ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="mt-1 inline-flex min-h-touch cursor-pointer items-center border-0 bg-transparent p-0 text-[14px] text-fg underline underline-offset-2"
        >
          {open ? showFewer : showAll}
        </button>
      ) : null}
    </>
  );
}
