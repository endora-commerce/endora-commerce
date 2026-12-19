import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import { HttpError, decodeCursor, encodeCursor } from '@endora-commerce/platform/http';

/**
 * The keyset cursor of the module's two lists (`contracts/admin-api.md`): the
 * sort key of the last item a page answered — a timestamp and the id that
 * breaks its ties — in the platform's opaque base64url encoding. The
 * management list pages by `created_at|id`, My announcements by
 * `published_at|id`, both descending.
 */

const SEPARATOR = '|';

export interface ListPosition {
  at: Date;
  id: string;
}

export function encodeListCursor(position: ListPosition): string {
  return encodeCursor(`${position.at.toISOString()}${SEPARATOR}${position.id}`);
}

/** The position a cursor names; a value this module did not issue is a 400. */
export function decodeListCursor(raw: string): ListPosition {
  const key = decodeCursor(raw);
  const split = key?.indexOf(SEPARATOR) ?? -1;
  if (key !== undefined && split > 0) {
    const at = new Date(key.slice(0, split));
    const id = key.slice(split + 1);
    if (!Number.isNaN(at.getTime()) && isUuidShape(id)) return { at, id };
  }
  throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The cursor is not one this API issued.', [
    { path: 'cursor', issue: 'Expected a cursor from a previous page' },
  ]);
}

/** A raw read answers the driver's value, which may be a string: normalise. */
export function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}
