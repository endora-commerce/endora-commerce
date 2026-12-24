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
 * the HTML and in the tab order: a link the keyboard reaches below the second row opens the list. The
 * button stands after the list, so opening it moves the focus to the first link it revealed; closing
 * it keeps the focus on the button and the button in sight.
 */
export function TwoRowList({ children, count, showAll, showFewer }: TwoRowListProps): ReactNode {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const revealed = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(count > LIKELY_TO_OVERFLOW);

  useEffect(() => {
    const element = list.current;
    if (!element || open) return;
    const observer = new ResizeObserver(() => setOverflows(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (open) revealed.current?.focus();
    else if (document.activeElement === button.current) button.current?.scrollIntoView({ block: 'nearest' });
    revealed.current = null;
  }, [open]);

  const toggle = (): void => {
    const element = list.current;
    if (!open && element) {
      const end = element.getBoundingClientRect().bottom;
      revealed.current = [...element.querySelectorAll('a')].find((link) => link.getBoundingClientRect().top >= end) ?? null;
    }
    setOpen(!open);
  };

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
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
          className="mt-1 inline-flex scroll-mt-32 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--brand-600)] min-h-touch cursor-pointer items-center border-0 bg-transparent p-0 text-[14px] text-fg underline underline-offset-2"
        >
          {open ? showFewer : showAll}
        </button>
      ) : null}
    </>
  );
}
