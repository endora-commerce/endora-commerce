import { describe, expect, it } from 'vitest';
import { MetadataStorage, type EntityMetadata } from '@mikro-orm/core';
import { SEO_META_CHANGED_EVENT, seoMetaChangedEventSchema } from '@endora-commerce/contracts';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import {
  applySeoMetaOverrideState,
  changedSeoMetaKeys,
  makeDeleteSeoMetaOverrideCommand,
  makeUpsertSeoMetaOverrideCommand,
  seoMetaOverrideAuditState,
  seoMetaOverrideHoldsNothing,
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

/**
 * Spec 216 (`data-model.md` §8) — the functions every whole-row decision of the SEO sheet import and
 * its undo goes through.
 */
describe('the whole state of an override', () => {
  const blank = () => Object.assign(new SeoMetaOverride(), { entityType: 'category', entityId: ENTITY, locale: 'pl-PL' });
  const empty = () => seoMetaOverrideAuditState(blank());

  it('holds nothing only when every value is null, one it does not know included', () => {
    expect(seoMetaOverrideHoldsNothing(empty())).toBe(true);
    expect(seoMetaOverrideHoldsNothing({ ...empty(), title: 'T' })).toBe(false);
    expect(seoMetaOverrideHoldsNothing({ ...empty(), robots: 'NOINDEX, FOLLOW' })).toBe(false);
  });

  it('names the changed values, reading an absent one as null and never an address key', () => {
    const { ogImageUrl: _ogImageUrl, ...older } = empty();
    expect(changedSeoMetaKeys(older, empty())).toEqual([]);
    expect(changedSeoMetaKeys(older, { ...empty(), ogImageUrl: '/a.png', locale: 'en-US' })).toEqual(['ogImageUrl']);
    expect(changedSeoMetaKeys(null, { ...empty(), title: 'T', description: 'D' })).toEqual(['description', 'title']);
    expect(changedSeoMetaKeys({ ...empty(), title: 'T' }, null)).toEqual(['title']);
  });

  /**
   * One value for each column of the entity that holds one. A new column without a fixture here
   * fails the test below, and with one it fails until the projection and its inverse carry it —
   * otherwise an import or its undo would drop it silently.
   */
  const FIXTURES: Record<string, unknown> = {
    title: 'Title',
    description: 'Description',
    ogTitle: 'OG title',
    ogDescription: 'OG description',
    ogImageUrl: '/image.png',
  };
  const NOT_A_VALUE = ['id', 'entityType', 'entityId', 'salesChannelId', 'locale', 'createdAt', 'updatedAt'];
  const metadata = (SeoMetaOverride as unknown as Record<symbol, EntityMetadata>)[MetadataStorage.META_SYMBOL]!;
  const columns = Object.keys(metadata.properties).filter((name) => !NOT_A_VALUE.includes(name));

  it('covers every value column of the entity', () => {
    expect(columns.sort()).toEqual(Object.keys(FIXTURES).sort());
  });

  it.each(columns)('%s changes the state and is written back by its inverse', (column) => {
    const row = Object.assign(blank(), { [column]: FIXTURES[column] });
    const state = seoMetaOverrideAuditState(row);
    expect(changedSeoMetaKeys(empty(), state)).not.toEqual([]);
    const written = blank();
    applySeoMetaOverrideState(written, state);
    expect((written as unknown as Record<string, unknown>)[column]).toBe(FIXTURES[column]);
    expect(seoMetaOverrideAuditState(written)).toEqual(state);
  });

  it('writes a value the state does not hold as null, and refuses one the row cannot store', () => {
    const row = Object.assign(blank(), { title: 'Old', ogTitle: 'Old' });
    applySeoMetaOverrideState(row, { title: 'New' });
    expect(seoMetaOverrideAuditState(row)).toMatchObject({ title: 'New', ogTitle: null, locale: 'pl-PL' });
    expect(() => applySeoMetaOverrideState(row, { robots: 'NOINDEX, FOLLOW' })).toThrow(/robots/);
    applySeoMetaOverrideState(row, { title: 'T', robots: null });
  });
});
