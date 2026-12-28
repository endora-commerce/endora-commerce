import { isIanaTimeZone } from './settings.js';

/**
 * The time zone a sales channel shows its dates in (issue #2991).
 *
 * One setting of `sales_channels`, read by every module that writes a moment for a customer: the
 * storefront's pages, the e-mails, the quote and comparison PDFs. A day without a time (a purchase
 * date, an invoice's sale date) is not a moment and is never moved by it.
 *
 * `returns.time_zone` overrides it for counting return days, and only for that.
 */
export const SALES_CHANNEL_TIME_ZONE_SETTING = 'sales_channels.time_zone';

/** The setting's default, and what a value the runtime does not know is read as. */
export const DEFAULT_SALES_CHANNEL_TIME_ZONE = 'Europe/Warsaw';

/** The zone a stored value names, or the default. */
export function salesChannelTimeZoneOf(value: unknown): string {
  return isIanaTimeZone(value) ? value : DEFAULT_SALES_CHANNEL_TIME_ZONE;
}

/**
 * The zone of a channel, or the platform-wide value for `null`. The caller passes the read of
 * {@link SALES_CHANNEL_TIME_ZONE_SETTING}. A setting that cannot be read is the default: a message
 * or a page is not lost for the sake of the zone its dates are written in.
 */
export async function salesChannelTimeZoneFor(
  read: (salesChannelId: string | null) => Promise<unknown>,
  salesChannelId: string | null,
): Promise<string> {
  try {
    return salesChannelTimeZoneOf(await read(salesChannelId));
  } catch {
    return DEFAULT_SALES_CHANNEL_TIME_ZONE;
  }
}

/**
 * A moment written in `language` and `timeZone`. `''` for none and for a value that is no date. A
 * language or a zone the runtime does not know is written in English and in the default zone.
 */
export function formatMoment(
  value: Date | string | null | undefined,
  language: string,
  timeZone: string,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>,
): string {
  if (value === null || value === undefined || value === '') return '';
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime())) return '';
  const zone = salesChannelTimeZoneOf(timeZone);
  try {
    return new Intl.DateTimeFormat(language, { ...options, timeZone: zone }).format(at);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone }).format(at);
  }
}
