'use client';

import { useEffect, useId, useRef, useState, type CSSProperties, type FocusEvent, type MouseEvent, type ReactNode } from 'react';

export interface TwoRowListProps {
  /** `li` elements, each holding one `btn btn--sm` link. */
  children: ReactNode;
  labelledBy: string;
  showAll: string;
  showFewer: string;
}

/**
 * A row is one line of a `btn--sm` (`1lh`) and its 14px of padding and border; rows are `gap-2` apart
 * and the box has `p-1` around them, so that a focus ring is not clipped.
 *
 * `md` and up, and only where a script can open the list again: without one the whole list shows.
 */
const CLOSED =
  'md:[@media(scripting:enabled)]:max-h-[calc(var(--two-rows)+1lh+14px+var(--spacing)*4)] md:[@media(scripting:enabled)]:overflow-hidden';
/**
 * The button takes the place of the third row. It needs no measuring: with two rows or fewer the list
 * is no taller than `--two-rows`, the second term is far below zero, and the button lies outside the
 * clipped box. So the server's HTML is already right, and nothing appears or moves when the script runs.
 */
const BUTTON_CLOSED = 'absolute inset-x-1 top-[min(calc(var(--two-rows)+var(--spacing)*3-2px),calc((100%-var(--two-rows)-var(--spacing)*2-1px)*9999))] bg-bg pb-4';

/** Each item's top and bottom, from the top of the first one. */
function places(list: HTMLUListElement): { top: number; bottom: number }[] {
  const boxes = [...list.children].map((item) => item.getBoundingClientRect());
  const start = boxes[0]?.top ?? 0;
  return boxes.map((box) => ({ top: Math.round(box.top - start), bottom: box.bottom - start }));
}

/**
 * A list of links: one row that scrolls sideways on a phone; from `md` up two wrapping rows and a
 * button for the rest. Every link is in the HTML and in the tab order: a link the keyboard reaches
 * below the second row opens the list. The button stands after the list, so opening it from the
 * keyboard moves the focus to the first link it revealed.
 */
export function TwoRowList({ children, labelledBy, showAll, showFewer }: TwoRowListProps): ReactNode {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [needed, setNeeded] = useState(true);
  /** The height of the first two rows once measured: a name that wraps makes its row taller. */
  const [twoRows, setTwoRows] = useState<number | null>(null);

  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = (): void => {
      const items = places(element);
      const rows = [...new Set(items.map((item) => item.top))].sort((a, b) => a - b);
      setNeeded(rows.length > 2);
      setTwoRows(rows.length > 2 ? Math.max(...items.filter((item) => item.top <= rows[1]!).map((item) => item.bottom)) : null);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const firstHidden = (): number => (twoRows === null || !list.current ? -1 : places(list.current).findIndex((item) => item.top >= twoRows));

  const openOnFocus = (event: FocusEvent<HTMLUListElement>): void => {
    const hidden = firstHidden();
    const focused = [...event.currentTarget.children].findIndex((item) => item.contains(event.target));
    if (!open && hidden !== -1 && focused >= hidden) setOpen(true);
  };

  const toggle = (event: MouseEvent): void => {
    if (open) {
      setOpen(false);
      requestAnimationFrame(() => button.current?.scrollIntoView({ block: 'nearest' }));
      return;
    }
    // `detail` is the number of mouse clicks: none for the keyboard and for a screen reader.
    const revealed = event.detail === 0 ? list.current?.children[firstHidden()]?.querySelector('a') : null;
    setOpen(true);
    revealed?.focus();
  };

  return (
    <div
      className={`relative -m-1 p-1 text-[12px] [--two-rows:calc(2lh+28px+var(--spacing)*2)] ${open ? '' : CLOSED}`}
      style={twoRows === null ? undefined : ({ '--two-rows': `${twoRows}px` } as CSSProperties)}
    >
      <ul
        ref={list}
        id={id}
        aria-labelledby={labelledBy}
        onFocus={openOnFocus}
        className="m-0 flex list-none gap-2 p-0 max-md:-m-1 max-md:overflow-x-auto max-md:p-1 md:flex-wrap"
      >
        {children}
      </ul>
      {needed ? (
        <div className={`hidden md:[@media(scripting:enabled)]:flex ${open ? 'mt-2' : BUTTON_CLOSED}`}>
          <button
            ref={button}
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={toggle}
            className="btn btn--ghost btn--sm scroll-mt-32 cursor-pointer underline underline-offset-2"
          >
            {open ? showFewer : showAll}
          </button>
        </div>
      ) : null}
    </div>
  );
}
