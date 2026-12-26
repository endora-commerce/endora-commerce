import type { FilterQuery } from '@mikro-orm/core';
import type { Invoice } from '../entities/invoice.entity.js';

/**
 * One bound of the invoice list's `filter[issuedFrom]` / `filter[issuedTo]`. A plain day
 * (`YYYY-MM-DD`) compares the day the document is dated (issue #3424), as `documentDayOf` reads it:
 * the UTC day where none is stored. A moment compares the moment of issue.
 *
 * A day anywhere on Earth begins at most 14 hours before that day in UTC and ends at most 12 hours
 * after it, so the moment is bounded as well: that is what the index on `issued_at` is read by.
 */
export function issuedBound(operator: '$gte' | '$lte', value: string | undefined): FilterQuery<Invoice>[] {
  if (!value) return [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return [{ issuedAt: { [operator]: new Date(value) } }];
  const edge = new Date(`${value}T${operator === '$gte' ? '00:00:00.000' : '23:59:59.999'}Z`);
  const outermost = new Date(edge.getTime() + (operator === '$gte' ? -14 : 12) * 3_600_000);
  return [
    { issuedAt: { [operator]: outermost } },
    { $or: [{ issuedOn: { [operator]: value } }, { issuedOn: null, issuedAt: { [operator]: edge } }] },
  ];
}
