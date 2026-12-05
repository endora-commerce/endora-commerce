import { useEffect, useRef, type RefObject } from 'react';

/**
 * Issue #2295 — the page's scroll keys reach the page.
 *
 * At >= 1024 px the document does not scroll: `.b2b-main-scroller` does. A browser sends
 * PageDown, Space, End and the arrows to the scroller around the focused element, or, with
 * nothing focused, to the document — which no longer moves. So `<main>` is focusable by script
 * (`tabIndex={-1}`, see `AppShell`), and this hook hands it the focus in two cases:
 *
 * - a scroll key pressed with nothing focused: `<main>` takes the focus during the keydown, and
 *   the browser's own default action then scrolls the page from it, at its own step sizes;
 * - a route change that left the focus nowhere or in the shell's chrome (`chrome`: the sidebar
 *   and the top bar), as a sidebar link does — Tab then continues into the new page.
 *
 * It never takes the focus from anything inside the page (a page that focuses its first field)
 * or outside the shell's chrome (an open dialog, the command palette), and it does nothing on
 * the first render.
 */

const SCROLL_KEYS = new Set(['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' ']);

function focusedNowhere(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active === document.documentElement;
}

export function useMainFocus(
  main: RefObject<HTMLElement | null>,
  chrome: readonly RefObject<HTMLElement | null>[],
  pathname: string,
): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!SCROLL_KEYS.has(event.key) || !focusedNowhere()) return;
      main.current?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onKeyDown);
    return (): void => document.removeEventListener('keydown', onKeyDown);
  }, [main]);

  const previousPath = useRef(pathname);
  const chromeRefs = useRef(chrome);
  chromeRefs.current = chrome;
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    const active = document.activeElement;
    const inChrome = chromeRefs.current.some(
      (ref) => ref.current !== null && active !== null && ref.current.contains(active),
    );
    if (focusedNowhere() || inChrome) main.current?.focus({ preventScroll: true });
  }, [main, pathname]);
}
