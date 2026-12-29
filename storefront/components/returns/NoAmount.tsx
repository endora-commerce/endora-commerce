import type { ReactNode } from 'react';

/** The place of an amount there is none of: a dash for the eye, the words for a screen reader. */
export function NoAmount({ words }: { words: string }): ReactNode {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{words}</span>
    </>
  );
}
