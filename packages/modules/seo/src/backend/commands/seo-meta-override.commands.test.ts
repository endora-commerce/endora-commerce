import { describe, expect, it } from 'vitest';
import { SEO_META_CHANGED_EVENT, seoMetaChangedEventSchema } from '@endora-commerce/contracts';
import type { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import {
  makeDeleteSeoMetaOverrideCommand,
  makeUpsertSeoMetaOverrideCommand,
  type SeoMetaOverrideAddress,
} from './seo-meta-override.commands.js';

/**
 * Issue #2688 — a committed write of a category's or CMS page's override announces
 * `SEO_META_CHANGED_EVENT` naming it, which is what drops the storefront's cached read. A product
 * row is announced by `catalog`'s product events instead, and a delete that found nothing changes
 * nothing to announce.
 */

const ENTITY = '00000000-0000-4000-8000-0000000000aa';
const address = (entityType: SeoMetaOverrideAddress['entityType']): SeoMetaOverrideAddress => ({
  entityType,
  entityId: ENTITY,
  channelId: null,
  locale: 'pl-PL',
});

describe('seo override Commands announce the change (#2688)', () => {
  it.each(['category', 'cms_page'] as const)('an upsert of a %s row names it', (entityType) => {
    const command = makeUpsertSeoMetaOverrideCommand({ address: address(entityType), existingId: null, fields: { title: 'T' } });
    const event = command.event?.({} as SeoMetaOverride);
    expect(event?.eventName).toBe(SEO_META_CHANGED_EVENT);
    const payload = seoMetaChangedEventSchema.parse(event?.payload);
    expect(payload.targets).toEqual([{ entityType, entityId: ENTITY }]);
  });

  it.each(['category', 'cms_page'] as const)('a delete of a %s row names it', (entityType) => {
    const command = makeDeleteSeoMetaOverrideCommand({ address: address(entityType), existingId: ENTITY });
    const event = command.event?.({ deleted: true });
    expect(seoMetaChangedEventSchema.parse(event?.payload).targets).toEqual([{ entityType, entityId: ENTITY }]);
  });

  it('a delete that removed nothing announces nothing', () => {
    const command = makeDeleteSeoMetaOverrideCommand({ address: address('category'), existingId: null });
    expect(command.event?.({ deleted: false })).toBeUndefined();
  });

  it('a product row is not announced here', () => {
    const product = { ...address('product'), channelId: ENTITY };
    expect(
      makeUpsertSeoMetaOverrideCommand({ address: product, existingId: null, fields: {} }).event?.({} as SeoMetaOverride),
    ).toBeUndefined();
    expect(makeDeleteSeoMetaOverrideCommand({ address: product, existingId: ENTITY }).event?.({ deleted: true })).toBeUndefined();
  });
});
