import type { ReactNode } from 'react';

/**
 * An announcement's title inside a page heading or its back link. Both are flex rows, so
 * a long word or address in an author's title would otherwise widen it past
 * the screen and push the status badge out of view.
 */
export function TitleText(props: { children: ReactNode }): ReactNode {
  return <span className="min-w-0 [overflow-wrap:anywhere]">{props.children}</span>;
}
