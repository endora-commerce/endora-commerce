import { Suspense, use, type ReactNode } from 'react';
import { Pagination, type NumberedPaginationProps } from './Pagination';

/** A numbered listing's control while its product count is still being read. */
export type NumberedListingPaginationProps = Omit<NumberedPaginationProps, 'mode' | 'totalPages' | 'counting'> & {
  /** The listing's product count: `null` when unknown, timed out or failed. Never rejects. */
  count: Promise<number | null>;
  /** The page size the page was read at, which turns the count into a number of pages. */
  pageSize: number;
};

/**
 * `specs/221-numbered-pagination/` (`contracts/listing-pages.md` §5, FR-033) — the numbered control
 * of a category page or `/catalog`, inside its own `Suspense` boundary that waits for the count.
 *
 * The page renders its products from the page read and never waits for the count: until the count
 * arrives the boundary shows previous and next, and the server HTML still ends with the whole
 * control once it does. A count that is unknown in the end adds "Page N" to them. Whatever decides the response status — a page past the end — is decided by
 * the page **before** it returns this, so it is outside the boundary and before the first flush.
 */
export function NumberedListingPagination(props: NumberedListingPaginationProps): ReactNode {
  const { count, pageSize, ...control } = props;
  return (
    <Suspense fallback={<Pagination mode="numbered" {...control} totalPages={null} counting />}>
      <CountedPagination count={count} pageSize={pageSize} {...control} />
    </Suspense>
  );
}

function CountedPagination(props: NumberedListingPaginationProps): ReactNode {
  const { count, pageSize, ...control } = props;
  const total = use(count);
  return <Pagination mode="numbered" {...control} totalPages={total === null ? null : Math.ceil(total / pageSize)} />;
}
