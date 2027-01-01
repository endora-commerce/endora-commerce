/**
 * The not-found log's eviction order (`specs/213-url-redirects/` ruling OQ-4, research R-10,
 * `contracts/storefront-map.md` §8), pure so it is tested without a database.
 *
 * At a channel's bound the paths that leave are, in this order: every path hit only once before
 * any path hit more often; within each of the two, the least recently hit first; ties by path. A
 * flood of one-off paths therefore evicts older one-off paths, then itself, and never a path that
 * keeps being requested.
 */

export interface EvictionCandidate {
  readonly id: string;
  readonly path: string;
  readonly hits: number;
  readonly lastSeenAt: Date;
}

/** The rows to delete so that at most `cap` remain, in eviction order. Does not change `rows`. */
export function selectEvictions<R extends EvictionCandidate>(rows: readonly R[], cap: number): R[] {
  const excess = rows.length - Math.max(0, cap);
  if (excess <= 0) return [];
  const ordered = [...rows].sort(evictionOrder);
  return ordered.slice(0, excess);
}

function evictionOrder(a: EvictionCandidate, b: EvictionCandidate): number {
  const tierA = a.hits <= 1 ? 0 : 1;
  const tierB = b.hits <= 1 ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;
  const seen = a.lastSeenAt.getTime() - b.lastSeenAt.getTime();
  if (seen !== 0) return seen;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}
