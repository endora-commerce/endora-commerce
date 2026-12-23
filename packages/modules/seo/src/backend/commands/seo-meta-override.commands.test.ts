import { describe, expect, it } from 'vitest';
import { MetadataStorage, type EntityMetadata } from '@mikro-orm/core';
import {
  SEO_META_CHANGED_EVENT,
  seoMetaChangedEventSchema,
  seoPageDirectivesChangedEventSchema,
  type SeoPageDirectivesChangedEvent,
} from '@endora-commerce/contracts';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import {
  SEO_META_OVERRIDE_AUDIT_KEYS,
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
    robots: 'NOINDEX, FOLLOW',
    canonicalKind: 'path',
    canonicalEntityType: 'cms_page',
    canonicalEntityId: ENTITY,
    canonicalPath: '/pl/c/wiertarki',
  };
  /** The kind says which of the canonical's columns count, so each is set with the others its kind needs. */
  const COMPANIONS: Record<string, Record<string, unknown>> = {
    canonicalKind: { canonicalPath: '/pl/c/wiertarki' },
    canonicalPath: { canonicalKind: 'path' },
    canonicalEntityType: { canonicalKind: 'entity', canonicalEntityId: ENTITY },
    canonicalEntityId: { canonicalKind: 'entity', canonicalEntityType: 'cms_page' },
  };
  const NOT_A_VALUE = ['id', 'entityType', 'entityId', 'salesChannelId', 'locale', 'createdAt', 'updatedAt'];
  const metadata = (SeoMetaOverride as unknown as Record<symbol, EntityMetadata>)[MetadataStorage.META_SYMBOL]!;
  const columns = Object.keys(metadata.properties).filter((name) => !NOT_A_VALUE.includes(name));

  it('covers every value column of the entity', () => {
    expect(columns.sort()).toEqual(Object.keys(FIXTURES).sort());
  });

  it.each(columns)('%s changes the state and is written back by its inverse', (column) => {
    const row = Object.assign(blank(), COMPANIONS[column], { [column]: FIXTURES[column] });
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
    expect(() => applySeoMetaOverrideState(row, { later: 'x' })).toThrow(/later/);
    applySeoMetaOverrideState(row, { title: 'T', later: null });
    expect(() => applySeoMetaOverrideState(row, { canonical: 'nowhere' })).toThrow(/canonical/);
    applySeoMetaOverrideState(row, { canonical: `cms_page:${ENTITY}` });
    applySeoMetaOverrideState(row, { title: 'T' });
    expect(row).toMatchObject({ canonicalKind: null, canonicalEntityType: null, canonicalEntityId: null, canonicalPath: null });
  });
});

/**
 * `specs/220-page-robots-canonical/` T006 — the robots directive and the canonical override ride the
 * same Commands as the other SEO fields: written beside them, recorded in the audit `before` / `after`
 * (`audit-state.md` §5: a platform-global record), a row whose fields are all `null` kept (today's
 * upsert rule), and `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` announced only when a directive changed — for
 * the written page and every page whose stored canonical names it by identity.
 */
describe('directive fields on the override Commands (220 T006)', () => {
  const NAMER_A = '00000000-0000-4000-8000-0000000000b1';
  const NAMER_B = '00000000-0000-4000-8000-0000000000b2';
  const TARGET_PRODUCT = '00000000-0000-4000-8000-0000000000c1';

  /** The rows the fake `em` holds, and what each `find` of the reverse lookup asked for. */
  function fakeEm(existing: Partial<SeoMetaOverride> | null, namers: Array<Pick<SeoMetaOverride, 'entityType' | 'entityId'>> = []) {
    const lookups: unknown[] = [];
    let row = existing === null ? null : ({ ...existing } as SeoMetaOverride);
    const em = {
      findOne: async () => row,
      create: (_cls: unknown, data: Partial<SeoMetaOverride>) => (row = { ...data } as SeoMetaOverride),
      persist: () => undefined,
      remove: () => {
        row = null;
      },
      flush: async () => undefined,
      find: async (_cls: unknown, where: unknown) => {
        lookups.push(where);
        return namers;
      },
    };
    return { em: em as never, lookups, current: () => row };
  }

  async function run<T>(command: { run: (ctx: never) => Promise<T> }, em: unknown): Promise<T> {
    return command.run({ em, actor: { kind: 'system' } } as never);
  }

  it('writes robots and the canonical columns, and records both in the audit states', async () => {
    const announced: SeoPageDirectivesChangedEvent[] = [];
    const store = fakeEm({ id: ENTITY, entityType: 'category', entityId: ENTITY, locale: 'pl-PL', salesChannelId: null, title: 'T' });
    const outcome = await run(
      makeUpsertSeoMetaOverrideCommand({
        address: address('category'),
        existingId: ENTITY,
        fields: { robots: 'NOINDEX, FOLLOW', canonical: { kind: 'entity', entityType: 'product', entityId: TARGET_PRODUCT } },
        announce: (event) => announced.push(event),
      }),
      store.em,
    );
    expect(store.current()).toMatchObject({
      robots: 'NOINDEX, FOLLOW',
      canonicalKind: 'entity',
      canonicalEntityType: 'product',
      canonicalEntityId: TARGET_PRODUCT,
      canonicalPath: null,
    });
    expect(outcome.before).toMatchObject({ title: 'T', robots: null, canonical: null });
    expect(outcome.after).toMatchObject({ title: 'T', robots: 'NOINDEX, FOLLOW', canonical: `product:${TARGET_PRODUCT}` });
  });

  it.each([
    ['self', { kind: 'self' } as const, { canonicalKind: 'self', canonicalEntityType: null, canonicalEntityId: null, canonicalPath: null }, 'self'],
    ['a path', { kind: 'path', path: '/en/c/drills' } as const, { canonicalKind: 'path', canonicalEntityType: null, canonicalEntityId: null, canonicalPath: '/en/c/drills' }, '/en/c/drills'],
    ['inherit', null, { canonicalKind: null, canonicalEntityType: null, canonicalEntityId: null, canonicalPath: null }, null],
  ])('writes %s as exactly one canonical shape', async (_label, canonical, columns, cell) => {
    const store = fakeEm({
      id: ENTITY,
      entityType: 'category',
      entityId: ENTITY,
      locale: 'pl-PL',
      canonicalKind: 'entity',
      canonicalEntityType: 'product',
      canonicalEntityId: TARGET_PRODUCT,
    });
    const outcome = await run(
      makeUpsertSeoMetaOverrideCommand({ address: address('category'), existingId: ENTITY, fields: { canonical } }),
      store.em,
    );
    expect(store.current()).toMatchObject(columns);
    expect((outcome.after as Record<string, unknown>)['canonical']).toBe(cell);
  });

  it('keeps a row whose fields are all null — the upsert rule is unchanged', async () => {
    const store = fakeEm({ id: ENTITY, entityType: 'category', entityId: ENTITY, locale: 'pl-PL', robots: 'NOINDEX, FOLLOW' });
    await run(
      makeUpsertSeoMetaOverrideCommand({ address: address('category'), existingId: ENTITY, fields: { robots: null, canonical: null } }),
      store.em,
    );
    expect(store.current()).not.toBeNull();
    expect(store.current()?.robots).toBeNull();
  });

  it('announces a directive change for the written page and every page naming it, on all channels', async () => {
    const announced: SeoPageDirectivesChangedEvent[] = [];
    const store = fakeEm({ id: ENTITY, entityType: 'category', entityId: ENTITY, locale: 'pl-PL' }, [
      { entityType: 'category', entityId: NAMER_A },
      { entityType: 'cms_page', entityId: NAMER_B },
      { entityType: 'category', entityId: NAMER_A },
    ]);
    await run(
      makeUpsertSeoMetaOverrideCommand({
        address: address('category'),
        existingId: ENTITY,
        fields: { robots: 'NOINDEX, NOFOLLOW' },
        announce: (event) => announced.push(event),
      }),
      store.em,
    );
    expect(announced).toHaveLength(1);
    const payload = seoPageDirectivesChangedEventSchema.parse(announced[0]);
    expect(payload.targets).toEqual([
      { entityType: 'category', entityId: ENTITY },
      { entityType: 'category', entityId: NAMER_A },
      { entityType: 'cms_page', entityId: NAMER_B },
    ]);
    expect(payload.salesChannelIds).toBeNull();
    // The reverse lookup asks for identity overrides naming exactly this page.
    expect(store.lookups).toEqual([{ canonicalKind: 'entity', canonicalEntityType: 'category', canonicalEntityId: { $in: [ENTITY] } }]);
  });

  it('announces nothing when only the title changed, or a directive was written unchanged', async () => {
    const announced: SeoPageDirectivesChangedEvent[] = [];
    const store = fakeEm({ id: ENTITY, entityType: 'category', entityId: ENTITY, locale: 'pl-PL', robots: 'NOINDEX, FOLLOW' });
    await run(
      makeUpsertSeoMetaOverrideCommand({
        address: address('category'),
        existingId: ENTITY,
        fields: { title: 'New', robots: 'NOINDEX, FOLLOW' },
        announce: (event) => announced.push(event),
      }),
      store.em,
    );
    expect(announced).toEqual([]);
    expect(store.lookups).toEqual([]);
  });

  it('a delete of a row holding a directive announces it; of a row without one, nothing', async () => {
    const announced: SeoPageDirectivesChangedEvent[] = [];
    const holding = fakeEm({ id: ENTITY, entityType: 'cms_page', entityId: ENTITY, locale: 'pl-PL', canonicalKind: 'self' });
    const outcome = await run(
      makeDeleteSeoMetaOverrideCommand({ address: address('cms_page'), existingId: ENTITY, announce: (event) => announced.push(event) }),
      holding.em,
    );
    expect((outcome.before as Record<string, unknown>)['canonical']).toBe('self');
    expect(announced.map((event) => event.targets)).toEqual([[{ entityType: 'cms_page', entityId: ENTITY }]]);

    announced.length = 0;
    const plain = fakeEm({ id: ENTITY, entityType: 'cms_page', entityId: ENTITY, locale: 'pl-PL', title: 'T' });
    await run(
      makeDeleteSeoMetaOverrideCommand({ address: address('cms_page'), existingId: ENTITY, announce: (event) => announced.push(event) }),
      plain.em,
    );
    expect(announced).toEqual([]);
  });

  it('splits more than 1 000 targets into several announcements', async () => {
    const announced: SeoPageDirectivesChangedEvent[] = [];
    const namers = Array.from({ length: 1500 }, (_, n) => ({
      entityType: 'category' as const,
      entityId: `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
    }));
    const store = fakeEm({ id: ENTITY, entityType: 'category', entityId: ENTITY, locale: 'pl-PL' }, namers);
    await run(
      makeUpsertSeoMetaOverrideCommand({
        address: address('category'),
        existingId: ENTITY,
        fields: { robots: 'NOINDEX, FOLLOW' },
        announce: (event) => announced.push(event),
      }),
      store.em,
    );
    expect(announced.map((event) => event.targets.length)).toEqual([1000, 501]);
    for (const event of announced) seoPageDirectivesChangedEventSchema.parse(event);
  });

  it('keeps the audit keys within the module allowlist', async () => {
    const store = fakeEm(null);
    const outcome = await run(
      makeUpsertSeoMetaOverrideCommand({ address: address('category'), existingId: null, fields: { robots: 'INDEX, NOFOLLOW' } }),
      store.em,
    );
    expect(Object.keys(outcome.after as object).sort()).toEqual([...SEO_META_OVERRIDE_AUDIT_KEYS].sort());
  });
});
