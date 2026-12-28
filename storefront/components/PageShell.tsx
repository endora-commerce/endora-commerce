'use client';

import { Fragment, type ReactNode } from 'react';

/**
 * The outermost element of every page (issue #3225).
 *
 * **Its children go through a keyed fragment made here, and the layout does not write the `div` itself.**
 * On a busy machine the page's data can still be arriving when React starts to hydrate. The first
 * element with a child that is not there yet is this one. The React inside Next 15 (and 16 before
 * 16.2) then starts the element again without going back to its own node, takes the first child for
 * it, reports error 418 and renders the whole page anew in the browser. A fragment has no node, so
 * starting it again is harmless. It is keyed, because React drops an unkeyed one, and made in a
 * client component, because one written in the layout can arrive late itself.
 *
 * With Next 16.2 or later the plain `div` can go back into the layout.
 */
export function PageShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-bg">
      <Fragment key="content">{children}</Fragment>
    </div>
  );
}
