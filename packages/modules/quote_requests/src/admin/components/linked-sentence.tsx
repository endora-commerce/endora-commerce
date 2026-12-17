import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** Stands in for the number while a sentence is translated, then is replaced by the link. */
export const LINK_MARK = '\u0000';

/**
 * `specs/213-quote-base-document/` (contracts/ui.md §3) — a translated sentence whose `{id}` is a
 * quote's number as a real link to that quote: translate with `{ id: LINK_MARK }`, then hand the
 * sentence here. The words around the number stay the translation's, in its order.
 */
export function LinkedSentence(props: { sentence: string; quote: { id: string; businessId: string } }): ReactNode {
  return (
    <>
      {props.sentence.split(LINK_MARK).map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <Link to={`/quote-requests/${props.quote.id}`} className="font-medium underline underline-offset-2">
              {props.quote.businessId}
            </Link>
          ) : null}
          {part}
        </Fragment>
      ))}
    </>
  );
}
