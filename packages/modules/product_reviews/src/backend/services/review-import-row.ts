import { z } from 'zod';
import { PRODUCT_REVIEW_STATUSES, type ProductReviewImportRefusal, type ProductReviewImportRow, type ProductReviewStatus } from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { primaryLanguage } from './rating-summary.service.js';

/** What one row of the *Product reviews* file says, by the rules of `specs/215-product-reviews/contracts/import-csv.md` §1. */

type SalesChannel = Awaited<ReturnType<SalesChannelResolutionPort['listAll']>>[number];

/** A review as its source had it, before its SKU is looked up. */
export interface ImportedReview {
  readonly sku: string;
  readonly salesChannelId: string;
  readonly language: string;
  readonly rating: number;
  readonly title: string | null;
  readonly body: string | null;
  readonly displayName: string | null;
  readonly createdAt: Date;
  readonly status: ProductReviewStatus;
  readonly verifiedAtSource: boolean;
  readonly externalSource: string;
  readonly externalId: string;
  readonly reply: { readonly body: string; readonly at: Date } | null;
}

export interface RowRefusal {
  readonly code: ProductReviewImportRefusal;
  /** The cell refused, for its sentence; absent where the value is long or names a person. */
  readonly value?: string;
}

const RATING = /^\d{1,3}(?:[.,]\d+)?$/;
const SOURCE = /^[a-z0-9_-]{1,64}$/;
const isoDate = z.union([z.string().date(), z.string().datetime({ offset: true, local: true })]);

/** UTC+14, the time zone furthest ahead: a date later than its own is not today's anywhere. */
const FURTHEST_AHEAD_MS = 14 * 60 * 60 * 1000;

/**
 * An ISO 8601 date or date-time that is not in the future; UTC where it names no offset. A space may stand
 * for the `T`, and an offset may leave out its colon or its minutes. A date alone may be today's
 * anywhere, because the platform does not know the shop's time zone; it is then never later than `now`.
 */
function readDate(value: string, now: Date): Date | null {
  const text = value
    .replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T')
    .replace(/(T.*[+-]\d{2}):?(\d{2})?$/, (_, start: string, minutes = '00') => `${start}:${minutes}`);
  if (!isoDate.safeParse(text).success) return null;
  if (!text.includes('T')) {
    if (text > new Date(now.getTime() + FURTHEST_AHEAD_MS).toISOString().slice(0, 10)) return null;
    const day = new Date(text);
    return day > now ? now : day;
  }
  const date = new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) || date > now ? null : date;
}

export function readImportRow(row: ProductReviewImportRow, channels: ReadonlyMap<string, SalesChannel>, now: Date): ImportedReview | RowRefusal {
  // PostgreSQL stores no NUL character.
  const cell = (column: keyof ProductReviewImportRow): string => row[column].replaceAll('\u0000', '').trim();

  const channel = channels.get(cell('channel'));
  if (channel === undefined) return { code: 'unknown_channel', value: cell('channel') };
  const wanted = cell('language').toLowerCase();
  const language =
    channel.languages.find((offered) => offered.toLowerCase() === wanted) ??
    channel.languages.find((offered) => primaryLanguage(offered) === primaryLanguage(wanted));
  if (language === undefined) return { code: 'language_not_offered', value: cell('language') };
  const rating = RATING.test(cell('rating')) ? Math.floor(Number(cell('rating').replace(',', '.')) + 0.5) : 0;
  if (rating < 1 || rating > 5) return { code: 'invalid_rating', value: cell('rating') };
  if (cell('title').length > 120) return { code: 'title_too_long' };
  if (cell('body').length > 5000) return { code: 'body_too_long' };
  if (cell('author_name').length > 60 || cell('author_name').includes('@')) return { code: 'invalid_author_name' };
  const createdAt = readDate(cell('created_at'), now);
  if (createdAt === null) return { code: 'invalid_created_at', value: cell('created_at') };
  const status = PRODUCT_REVIEW_STATUSES.find((known) => known === (cell('status') || 'approved'));
  if (status === undefined) return { code: 'invalid_status', value: cell('status') };
  const verified = cell('verified_at_source') || 'false';
  if (verified !== 'true' && verified !== 'false') return { code: 'invalid_verified_at_source', value: verified };
  const [source, externalId] = [cell('source'), cell('external_id')];
  if (verified === 'true' && (source === '' || externalId === '')) return { code: 'verified_requires_source' };
  if (!SOURCE.test(source)) return { code: 'invalid_source' };
  if (externalId === '' || externalId.length > 128) return { code: 'invalid_external_id' };
  const reply = cell('reply');
  if (reply.length > 2000) return { code: 'reply_too_long' };
  const repliedAt = cell('reply_at') === '' ? createdAt : readDate(cell('reply_at'), now);
  if (reply !== '' && repliedAt === null) return { code: 'invalid_reply_at', value: cell('reply_at') };
  return {
    sku: cell('sku'),
    salesChannelId: channel.id,
    language,
    rating,
    title: cell('title') || null,
    body: cell('body') || null,
    displayName: cell('author_name') || null,
    createdAt,
    status,
    verifiedAtSource: verified === 'true',
    externalSource: source,
    externalId,
    reply: reply === '' || repliedAt === null ? null : { body: reply, at: repliedAt },
  };
}
