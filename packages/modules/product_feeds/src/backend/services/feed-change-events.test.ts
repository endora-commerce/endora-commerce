import { describe, expect, it } from 'vitest';
import { feedChangeOf } from './feed-change-events.js';

const updated = (...changedFields: string[]) => feedChangeOf('product.updated.v1', { productId: 'p', changedFields });

describe('which events change a feed (issue #439)', () => {
  it.each(['status', 'scopedStatus', 'publicationWindow', 'audience', 'visibility', 'allowedOrganizationIds', 'archivedAt'])(
    'an update of %s, on every channel: the event names none',
    (field) => {
      expect(updated('name', field)).toBe('every-channel');
    },
  );

  it('not an update of anything else, however many products an import announces', () => {
    expect(updated('name', 'description', 'attributeValues', 'categoryIds', 'basePrice')).toBeNull();
    expect(updated()).toBeNull();
    expect(feedChangeOf('product.updated.v1', { productId: 'p' })).toBeNull();
  });

  it('a deletion', () => {
    expect(feedChangeOf('product.deleted.v1', { productId: 'p' })).toBe('every-channel');
  });

  it('a product that joins or leaves a channel, on that channel only', () => {
    const membership = { channelId: 'c1', entityId: 'p', op: 'remove' };
    expect(feedChangeOf('sales_channels.membership_changed', { ...membership, entityType: 'product' })).toEqual({ channelId: 'c1' });
    expect(feedChangeOf('sales_channels.membership_changed', { ...membership, entityType: 'category' })).toBeNull();
  });

  it('a deleted channel, whose products move to the default one without another word', () => {
    expect(feedChangeOf('sales_channels.lifecycle_changed', { channelCode: 'x', invalidateAll: true })).toBe('every-channel');
    expect(feedChangeOf('sales_channels.lifecycle_changed', { channelCode: 'x', invalidateAll: false })).toBeNull();
  });
});
