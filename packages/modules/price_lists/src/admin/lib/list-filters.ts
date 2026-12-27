import {
  isUuidShape,
  type PriceBookAudienceKind,
  type PriceBookStatus,
  type PriceBookType,
} from '@endora-commerce/contracts';
import { AUDIENCE_KINDS, BOOK_STATUSES, BOOK_TYPES } from './book-labels.js';

/**
 * The price-book list's filters as the address carries them, and as a saved
 * view stores them (issue #408): one text value under the parameter's own name.
 * The page number is the reader's place in the list, not a filter.
 */
export const FILTER_KEYS = ['search', 'type', 'status', 'currency', 'channelId', 'audienceKind', 'memberId'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

const isOneOf =
  <T extends string>(values: readonly T[]) =>
  (value: string): value is T =>
    (values as readonly string[]).includes(value);

export const isBookType = isOneOf<PriceBookType>(BOOK_TYPES);
export const isBookStatus = isOneOf<PriceBookStatus>(BOOK_STATUSES);
export const isAudienceKind = isOneOf<PriceBookAudienceKind>(AUDIENCE_KINDS);

/** The longest search `GET …/price-books` takes (`priceBookListQuerySchema`). */
const SEARCH_MAX = 200;

/** Whether the list takes the value: one it does not would be refused by the server, or ignored unseen. */
const TAKES: Record<FilterKey, (value: string) => boolean> = {
  search: (value) => value.length <= SEARCH_MAX,
  type: isBookType,
  status: isBookStatus,
  currency: (value) => /^[A-Z]{3}$/.test(value),
  channelId: isUuidShape,
  audienceKind: isAudienceKind,
  memberId: isUuidShape,
};

function filtersFrom(read: (key: FilterKey) => unknown): Record<string, string> {
  const filters: Record<string, string> = {};
  for (const key of FILTER_KEYS) {
    const raw = read(key);
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value !== '' && TAKES[key](value)) filters[key] = value;
  }
  // A member is one of an audience kind; without the kind the toolbar has no control that shows it.
  if (!('audienceKind' in filters)) delete filters['memberId'];
  return filters;
}

/** What *Save view* stores: the filters in the address. */
export function toSavedFilters(params: URLSearchParams): Record<string, string> {
  return filtersFrom((key) => params.get(key));
}

/**
 * The address a saved view stands for, on its first page. What the list no
 * longer takes — an unknown key, status or id — is dropped rather than sent.
 */
export function fromSavedFilters(filters: Record<string, unknown>): URLSearchParams {
  return new URLSearchParams(filtersFrom((key) => filters[key]));
}
