import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Below 1024 px the kit's `StickyFormActions` is fixed to the bottom of the viewport, so the end
 * of the form scrolls under it. The kit pads only a `.b2b-page` wrapper, by a fixed 88 px — less
 * than this screen's bar, whose two buttons stack at a phone's width (and grow with a note or a
 * refusal). Mounted right after the bar, this keeps room as tall as the bar is now, so the last
 * field of the form can still be scrolled clear of it and tapped. Hidden from 1024 px, where the
 * bar is in the flow.
 */
export function StickyFormActionsRoom(): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const bar = ref.current?.parentElement?.querySelector<HTMLElement>('[data-slot="sticky-form-actions"]');
    if (!bar) return undefined;
    const measure = (): void => setHeight(Math.ceil(bar.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} aria-hidden="true" data-slot="sticky-form-actions-room" className="lg:hidden" style={{ height: `${height}px` }} />;
}
