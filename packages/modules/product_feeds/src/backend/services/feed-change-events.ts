/**
 * Which events say that a product may have started or stopped being sellable in
 * a feed's channel (issue #439). Stock, prices, categories and attributes are
 * not among them: those changes wait for the feed's schedule.
 */

/** Marks every feed that runs early, or only those of the named channel. */
export type FeedChange = { readonly channelId: string } | 'every-channel';

/**
 * The `changedFields` of `product.updated.v1` that decide it. A product write
 * names a scope's status `scopedStatus`; the undo of a bulk edit names columns,
 * which are spelled the same.
 *
 * An import announces every product it touches, so the event alone says nothing.
 */
export const SELLABILITY_FIELDS: ReadonlySet<string> = new Set([
  'status',
  'scopedStatus',
  'publicationWindow',
  'audience',
  'visibility',
  'allowedOrganizationIds',
  'archivedAt',
]);

/**
 * A new product is not listed: it reaches a channel through
 * `sales_channels.membership_changed`, which also names the channel. Nor is
 * `product.archived.v1`, sent beside an update that names `archivedAt`.
 */
export const FEED_CHANGE_EVENTS = [
  'product.updated.v1',
  'product.deleted.v1',
  'sales_channels.membership_changed',
  'sales_channels.lifecycle_changed',
] as const;
export type FeedChangeEvent = (typeof FEED_CHANGE_EVENTS)[number];

/** `null` when the event changes no feed. */
export function feedChangeOf(event: FeedChangeEvent, payload: unknown): FeedChange | null {
  const p = (payload ?? {}) as Record<string, unknown>;
  switch (event) {
    case 'product.updated.v1': {
      const fields = p['changedFields'];
      // The event names neither the channel nor the language, not even for a change in one scope.
      return Array.isArray(fields) && fields.some((field) => SELLABILITY_FIELDS.has(String(field))) ? 'every-channel' : null;
    }
    case 'product.deleted.v1':
      return 'every-channel';
    case 'sales_channels.membership_changed':
      if (p['entityType'] !== 'product') return null;
      return typeof p['channelId'] === 'string' ? { channelId: p['channelId'] } : 'every-channel';
    case 'sales_channels.lifecycle_changed':
      // Deleting a channel moves the products that have no other to the default
      // channel and announces no membership. This is the only word of it.
      return p['invalidateAll'] === true ? 'every-channel' : null;
  }
}
