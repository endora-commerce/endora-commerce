import { describe, expect, it } from 'vitest';
import { CMS_CONTENT_CHANGED_EVENT } from '@endora-commerce/contracts';
import { createCmsPageAddressSource } from './url-address-source.js';

/**
 * `specs/213-url-redirects/` T089a — which CMS pages a `cms.content_changed.v1` may have moved,
 * answered by this module's own source so that `url_redirects` never reads the payload. Block,
 * template, hook and asset changes move no page address; a page change names its pages through
 * `pageIds`; a page change without them asks for every page. Nothing here reads the database.
 */

const source = createCmsPageAddressSource({
  emFactory: () => {
    throw new Error('changedIds reads no row');
  },
  channels: { getById: async () => null } as never,
  permissions: { listPermissions: async () => [] },
});

const envelope = { eventId: 'e-1', occurredAt: '2026-12-20T00:00:00.000Z' };
const changedIds = (payload: unknown, event = CMS_CONTENT_CHANGED_EVENT) => {
  if (source.changedIds === undefined) throw new Error('the cms_page source answers changedIds');
  return source.changedIds(event, payload);
};

describe('cms_page address source — changed ids (213 T089a)', () => {
  it('answers no page for a block, template, hook or assets change', () => {
    expect(changedIds({ ...envelope, kind: 'block', codes: ['footer'] })).toEqual([]);
    expect(changedIds({ ...envelope, kind: 'template' })).toEqual([]);
    expect(changedIds({ ...envelope, kind: 'hook', codes: ['header'] })).toEqual([]);
    expect(changedIds({ ...envelope, kind: 'assets', assetIds: ['a-1'] })).toEqual([]);
  });

  it('answers the page ids a page change names', () => {
    expect(changedIds({ ...envelope, kind: 'page', slugs: ['about'], pageIds: ['p-1', 'p-2'] })).toEqual(['p-1', 'p-2']);
    expect(changedIds({ ...envelope, kind: 'page', slugs: ['zone/leaf'], addressesMoved: true, pageIds: ['p-3'] })).toEqual(['p-3']);
  });

  it('answers every page for a page change without page ids', () => {
    expect(changedIds({ ...envelope, kind: 'page', slugs: ['about'] })).toBe('*');
  });

  it('answers every page for a payload it cannot read, or an event it did not declare', () => {
    expect(changedIds(null)).toBe('*');
    expect(changedIds({ ...envelope, kind: 'page', slugs: ['about'], pageIds: 'p-1' })).toBe('*');
    expect(changedIds({ ...envelope, kind: 'something-new' })).toBe('*');
    expect(changedIds({ ...envelope, kind: 'block', codes: ['footer'] }, 'cms.other.v1')).toBe('*');
  });
});
