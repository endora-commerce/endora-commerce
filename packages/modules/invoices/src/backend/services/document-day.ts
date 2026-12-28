import { z } from 'zod';
import { DEFAULT_SALES_CHANNEL_TIME_ZONE, SALES_CHANNEL_TIME_ZONE_SETTING, salesChannelTimeZoneOf } from '@endora-commerce/contracts';
import { SettingNotRegistered, SettingOutOfScopeForChannel } from '@endora-commerce/platform/kernel';
import type { SettingsReader } from './seller-settings.js';

/** The time zone of a sales channel. */
export type DocumentTimeZoneResolver = (salesChannelId: string | null) => Promise<string>;

/**
 * The zone the customer reads the channel's dates in, `sales_channels.time_zone` (issue #2991).
 *
 * A value that is not set or names no zone is the shipped default. A read that **fails** is not:
 * a page may show a date in the default zone, but a document would keep that date and its number
 * for good. The error goes on, nothing is issued, and the issue is repeated.
 */
export function createDocumentTimeZoneResolver(settings: SettingsReader): DocumentTimeZoneResolver {
  return async (salesChannelId) => {
    try {
      return salesChannelTimeZoneOf(await settings.get(SALES_CHANNEL_TIME_ZONE_SETTING, salesChannelId, z.unknown()));
    } catch (error) {
      if (error instanceof SettingNotRegistered || error instanceof SettingOutOfScopeForChannel) return DEFAULT_SALES_CHANNEL_TIME_ZONE;
      throw error;
    }
  };
}

/** When a document is issued: the moment, and the day it is dated. */
export interface MomentOfIssue {
  readonly issuedAt: Date;
  /** `YYYY-MM-DD`. The printed issue date, the default sale date and the number all take this day. */
  readonly issuedOn: string;
}

/** The day `issuedAt` falls on in `timeZone`, as `YYYY-MM-DD`. */
export function documentDay(issuedAt: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(issuedAt);
  const part = (type: string): string => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The day a past moment falls on in the zone the channel's documents are dated in. */
export async function documentDayAt(
  timeZoneOf: DocumentTimeZoneResolver | undefined,
  salesChannelId: string | null,
  moment: Date,
): Promise<string> {
  return documentDay(moment, (await timeZoneOf?.(salesChannelId)) ?? DEFAULT_SALES_CHANNEL_TIME_ZONE);
}

/**
 * Issue #3424 — reads the clock and the channel's zone once for one document. Nothing else in this
 * module derives a day from a moment of issue.
 */
export async function momentOfIssue(
  timeZoneOf: DocumentTimeZoneResolver | undefined,
  salesChannelId: string | null,
): Promise<MomentOfIssue> {
  const issuedAt = new Date();
  return { issuedAt, issuedOn: await documentDayAt(timeZoneOf, salesChannelId, issuedAt) };
}
