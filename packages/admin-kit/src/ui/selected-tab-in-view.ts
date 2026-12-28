import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Kept free beside the selected tab: past the strip's fade, so the next tab shows that there is one. */
const MARGIN = 32;

/**
 * Scrolls `strip` sideways until its selected tab is in view, and not at all when it already is.
 * It moves the strip's own `scrollLeft`, never `scrollIntoView`, which would move the page as well,
 * and at once, so there is no motion to reduce.
 */
export function showSelectedTab(strip: HTMLElement): void {
  const tab = strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (tab === null) return;
  const frame = strip.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  // A tab wider than the strip shows its start.
  const before = box.left - MARGIN - frame.left;
  const after = box.right + MARGIN - frame.right;
  if (before < 0) strip.scrollLeft += before;
  else if (after > 0) strip.scrollLeft += Math.min(after, before);
}

/**
 * Issue #3630 — keeps a tab strip's selected tab in view on a narrow screen: when the strip appears,
 * and when the selection changes by whatever means (a link, the keyboard, the browser's back
 * button). The strip is watched rather than the selection, because a contributed tab can arrive
 * after the strip, selected. A reader's own swipe changes neither, so it is left alone.
 */
export function useSelectedTabInView(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = ref.current;
    if (strip === null) return undefined;
    showSelectedTab(strip);
    const observer = new MutationObserver(() => showSelectedTab(strip));
    observer.observe(strip, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected'] });
    return () => observer.disconnect();
  }, []);
  return ref;
}
