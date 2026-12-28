import type { FilterQuery } from '@mikro-orm/core';
import { ERROR_CODES, calendarDateSchema } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { Invoice } from '../entities/invoice.entity.js';

/**
 * One bound of the invoice list's `filter[issuedFrom]` / `filter[issuedTo]`. A plain day
 * (`YYYY-MM-DD`) compares the day the document is dated (issue #3424), as `documentDayOf` reads it:
 * the UTC day where none is stored. A moment compares the moment of issue. Anything else, a day the
 * calendar does not have included, is refused.
 *
 * A day anywhere on Earth begins at most 14 hours before that day in UTC and ends at most 12 hours
 * after it, so the moment is bounded as well: that is what the index on `issued_at` is read by.
 */
export function issuedBound(operator: '$gte' | '$lte', value: string | undefined): FilterQuery<Invoice>[] {
  if (!value) return [];
  if (!calendarDateSchema.safeParse(value).success) {
    const moment = new Date(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(moment.getTime())) {
      const path = operator === '$gte' ? 'filter[issuedFrom]' : 'filter[issuedTo]';
      throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `\`${path}\` is not a date.`, [
        { path, issue: 'Expected a day (YYYY-MM-DD) or a moment (ISO 8601)' },
      ]);
    }
    return [{ issuedAt: { [operator]: moment } }];
  }
  const edge = new Date(`${value}T${operator === '$gte' ? '00:00:00.000' : '23:59:59.999'}Z`);
  const outermost = new Date(edge.getTime() + (operator === '$gte' ? -14 : 12) * 3_600_000);
  return [
    { issuedAt: { [operator]: outermost } },
    { $or: [{ issuedOn: { [operator]: value } }, { issuedOn: null, issuedAt: { [operator]: edge } }] },
  ];
}
