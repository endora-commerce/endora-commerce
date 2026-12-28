import { salesChannelTimeZoneOf } from '@endora-commerce/contracts';

/**
 * A moment on a page, in the time zone of the store (`ServerContext.timeZone`, issue #2991): the
 * same date and hour as in the e-mails and on the documents, whatever the zone of the server.
 *
 * Only for a moment. A day without a time (a purchase date a customer typed) has no zone and is
 * formatted in UTC where it is shown.
 */
export function formatDay(iso: string, locale: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString(locale, { timeZone: salesChannelTimeZoneOf(timeZone) });
}

/** {@link formatDay} with the hour. */
export function formatDayAndTime(iso: string, locale: string, timeZone: string): string {
  return new Date(iso).toLocaleString(locale, { timeZone: salesChannelTimeZoneOf(timeZone) });
}
