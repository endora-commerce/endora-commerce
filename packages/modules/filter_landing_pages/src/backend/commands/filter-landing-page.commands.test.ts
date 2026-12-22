import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { FILTER_LANDING_PAGES_CHANGED_EVENT, filterLandingPagesChangedEventSchema } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { FilterLandingPage } from '../entities/filter-landing-page.entity.js';
import type { FilterLandingPageLanguage } from '../entities/filter-landing-page-language.entity.js';
import type { PreparedLandingPage } from '../services/landing-page-writer.js';
import {
  FILTER_LANDING_PAGE_AUDIT_KEYS,
  makeCreateFilterLandingPageCommand,
  makeDeleteFilterLandingPageCommand,
  makeUpdateFilterLandingPageCommand,
} from './filter-landing-page.commands.js';

/**
 * `specs/218-filter-landing-pages/` T013 — the three landing page Commands on the real
 * {@link CommandBus} with a recording audit port and an in-memory entity manager: one audit entry
 * each with the page and its versions before and after (platform-global records, so values may be
 * recorded — `specs/conventions/audit-state.md` §5), each Page Builder document recorded as
 * `{ bytes, sha256 }` (data-model.md §8), `changedFields` naming what an update changed, the
 * `expectedVersion` conflict, and one `filter_landing_pages.changed.v1` after commit.
 */

const CHANNEL = '21800000-0000-4000-8000-0000000000c1';
const CATEGORY = '21800000-0000-4000-8000-0000000000ca';
const PAGE = '21800000-0000-4000-8000-000000000001';

// Keys in sorted order: the digest is taken over them, so the expectation below can serialise as is.
const INTRO = { content: [{ props: { text: 'Najlepsze wiertarki Bosch' }, type: 'Text' }], root: { props: {} } };
const FOOTER = { content: [{ props: { text: 'Stopka' }, type: 'Text' }], root: { props: {} } };

function digest(document: unknown): { bytes: number; sha256: string } {
  const text = JSON.stringify(document);
  return { bytes: Buffer.byteLength(text, 'utf8'), sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
}

function prepared(overrides: Partial<PreparedLandingPage> = {}): PreparedLandingPage {
  return {
    salesChannelId: CHANNEL,
    categoryId: CATEGORY,
    code: 'drills-bosch',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    filterSignature: 'brand=bosch',
    isActive: true,
    position: 0,
    languages: [
      {
        languageCode: 'pl-PL',
        slug: 'wiertarki-bosch',
        title: 'Wiertarki Bosch',
        metaDescription: null,
        heading: 'Wiertarki Bosch',
        introContent: INTRO,
        footerContent: null,
      },
      {
        languageCode: 'en-US',
        slug: 'drills-bosch',
        title: 'Bosch drills',
        metaDescription: 'Drills by Bosch',
        heading: 'Bosch drills',
        introContent: null,
        footerContent: FOOTER,
      },
    ],
    ...overrides,
  };
}

function harness() {
  const pages: FilterLandingPage[] = [];
  const versions: FilterLandingPageLanguage[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const pendingCreates: object[] = [];
  const pendingRemoves: object[] = [];
  const tableOf = (entity: unknown): object[] => (entity === FilterLandingPage ? pages : versions);
  const matches = (candidate: object, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, value]) => (candidate as Record<string, unknown>)[key] === value);
  const em = {
    async findOne(entity: unknown, where: Record<string, unknown>) {
      return tableOf(entity).find((candidate) => matches(candidate, where)) ?? null;
    },
    async find(entity: unknown, where: Record<string, unknown> = {}) {
      return tableOf(entity).filter((candidate) => matches(candidate, where));
    },
    create(entity: new () => object, data: Record<string, unknown>) {
      return Object.assign(new entity(), data);
    },
    persist(target: object) {
      if (!pages.includes(target as FilterLandingPage) && !versions.includes(target as FilterLandingPageLanguage)) pendingCreates.push(target);
      return em;
    },
    remove(target: object) {
      pendingRemoves.push(target);
      return em;
    },
    async flush() {
      for (const created of pendingCreates.splice(0)) {
        if (created instanceof FilterLandingPage) pages.push(created);
        else versions.push(created as FilterLandingPageLanguage);
      }
      for (const removed of pendingRemoves.splice(0)) {
        const table = removed instanceof FilterLandingPage ? pages : versions;
        const at = (table as object[]).indexOf(removed);
        if (at >= 0) table.splice(at, 1);
      }
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('a landing page write recorded its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const eventBus = new EventBus<Record<string, EventBase>>();
  eventBus.on(FILTER_LANDING_PAGES_CHANGED_EVENT, (payload) => {
    events.push(payload as unknown as Record<string, unknown>);
  });
  return { pages, versions, audits, events, bus: new CommandBus(orm, audit, eventBus) };
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('filter_landing_pages unit test: commands', fn);

async function seeded() {
  const h = harness();
  await asSystem(() => h.bus.run(makeCreateFilterLandingPageCommand({ id: PAGE, prepared: prepared() })));
  h.audits.length = 0;
  h.events.length = 0;
  return h;
}

describe('filter_landing_page.create (218 T013)', () => {
  it('stores the page at version 1 with one row per language', async () => {
    const h = harness();
    const result = await asSystem(() => h.bus.run(makeCreateFilterLandingPageCommand({ id: PAGE, prepared: prepared() })));
    expect(result.page).toMatchObject({ id: PAGE, code: 'drills-bosch', filterSignature: 'brand=bosch', version: 1 });
    expect(h.pages).toHaveLength(1);
    expect(h.versions.map((v) => [v.languageCode, v.slug, v.salesChannelId, v.categoryId, v.filterLandingPageId])).toEqual([
      ['pl-PL', 'wiertarki-bosch', CHANNEL, CATEGORY, PAGE],
      ['en-US', 'drills-bosch', CHANNEL, CATEGORY, PAGE],
    ]);
    expect(h.versions.every((v) => v.contentChangedAt instanceof Date)).toBe(true);
  });

  it('records one entry: the page and its versions after, documents as { bytes, sha256 }', async () => {
    const h = harness();
    await asSystem(() => h.bus.run(makeCreateFilterLandingPageCommand({ id: PAGE, prepared: prepared() })));
    expect(h.audits).toHaveLength(1);
    const entry = h.audits[0]!;
    expect(entry).toMatchObject({ action: 'filter_landing_page.create', objectType: 'filter_landing_page', objectId: PAGE, stateBefore: null });
    const after = entry['stateAfter'] as Record<string, unknown>;
    expect(after).toMatchObject({
      id: PAGE,
      salesChannelId: CHANNEL,
      categoryId: CATEGORY,
      code: 'drills-bosch',
      filters: [{ attributeKey: 'brand', values: ['bosch'] }],
      filterSignature: 'brand=bosch',
      isActive: true,
      position: 0,
      version: 1,
    });
    expect(after['languages']).toEqual([
      {
        languageCode: 'pl-PL',
        slug: 'wiertarki-bosch',
        title: 'Wiertarki Bosch',
        metaDescription: null,
        heading: 'Wiertarki Bosch',
        introContent: digest(INTRO),
        footerContent: null,
      },
      {
        languageCode: 'en-US',
        slug: 'drills-bosch',
        title: 'Bosch drills',
        metaDescription: 'Drills by Bosch',
        heading: 'Bosch drills',
        introContent: null,
        footerContent: digest(FOOTER),
      },
    ]);
    expect(JSON.stringify(entry)).not.toContain('Najlepsze wiertarki');
  });

  it('keeps the state inside the module\'s audit allowlist', async () => {
    const h = harness();
    await asSystem(() => h.bus.run(makeCreateFilterLandingPageCommand({ id: PAGE, prepared: prepared() })));
    const after = h.audits[0]!['stateAfter'] as Record<string, unknown>;
    for (const key of Object.keys(after)) expect(FILTER_LANDING_PAGE_AUDIT_KEYS).toContain(key);
  });

  it('announces the page, its channel and its category after commit', async () => {
    const h = harness();
    await asSystem(() => h.bus.run(makeCreateFilterLandingPageCommand({ id: PAGE, prepared: prepared() })));
    expect(h.events).toHaveLength(1);
    const event = filterLandingPagesChangedEventSchema.parse(h.events[0]);
    expect(event).toMatchObject({ landingPageIds: [PAGE], salesChannelIds: [CHANNEL], categoryIds: [CATEGORY], cause: 'write' });
  });
});

describe('filter_landing_page.update (218 T013)', () => {
  it('writes the new values, bumps the version and records the page before and after', async () => {
    const h = await seeded();
    const result = await asSystem(() =>
      h.bus.run(makeUpdateFilterLandingPageCommand({ id: PAGE, expectedVersion: 1, prepared: prepared({ code: 'drills-bosch-2', position: 3 }) })),
    );
    expect(result.page).toMatchObject({ code: 'drills-bosch-2', position: 3, version: 2 });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'filter_landing_page.update',
      objectId: PAGE,
      stateBefore: { code: 'drills-bosch', position: 0, version: 1 },
      stateAfter: { code: 'drills-bosch-2', position: 3, version: 2, changedFields: ['code', 'position'] },
    });
    expect(h.events).toHaveLength(1);
  });

  it('names a changed document in changedFields and records only its digest', async () => {
    const h = await seeded();
    const changed = { content: [{ props: { text: 'Nowy wstęp' }, type: 'Text' }], root: { props: {} } };
    const base = prepared();
    await asSystem(() =>
      h.bus.run(
        makeUpdateFilterLandingPageCommand({
          id: PAGE,
          expectedVersion: 1,
          prepared: { ...base, languages: [{ ...base.languages[0]!, introContent: changed }, base.languages[1]!] },
        }),
      ),
    );
    const after = h.audits[0]!['stateAfter'] as Record<string, unknown>;
    expect(after['changedFields']).toEqual(['languages.pl-PL.introContent']);
    expect((after['languages'] as Array<Record<string, unknown>>)[0]!['introContent']).toEqual(digest(changed));
    expect(JSON.stringify(h.audits[0])).not.toContain('Nowy wstęp');
  });

  it('takes languages as the complete set: a language left out is deleted, a new one created', async () => {
    const h = await seeded();
    const base = prepared();
    await asSystem(() =>
      h.bus.run(
        makeUpdateFilterLandingPageCommand({
          id: PAGE,
          expectedVersion: 1,
          prepared: {
            ...base,
            languages: [base.languages[0]!, { ...base.languages[1]!, languageCode: 'de-DE', slug: 'bosch-bohrer' }],
          },
        }),
      ),
    );
    expect(h.versions.map((v) => v.languageCode).sort()).toEqual(['de-DE', 'pl-PL']);
    expect((h.audits[0]!['stateAfter'] as Record<string, unknown>)['changedFields']).toEqual(['languages.de-DE', 'languages.en-US']);
  });

  it('moves contentChangedAt of a version whose content changed, and of every version when the filters change', async () => {
    const h = await seeded();
    const stamp = new Date('2020-01-01T00:00:00Z');
    for (const version of h.versions) version.contentChangedAt = stamp;
    const base = prepared();
    await asSystem(() =>
      h.bus.run(
        makeUpdateFilterLandingPageCommand({
          id: PAGE,
          expectedVersion: 1,
          prepared: { ...base, languages: [{ ...base.languages[0]!, title: 'Nowy tytuł' }, base.languages[1]!] },
        }),
      ),
    );
    const byLanguage = (code: string) => h.versions.find((v) => v.languageCode === code)!;
    expect(byLanguage('pl-PL').contentChangedAt).not.toEqual(stamp);
    expect(byLanguage('en-US').contentChangedAt).toEqual(stamp);

    for (const version of h.versions) version.contentChangedAt = stamp;
    await asSystem(() =>
      h.bus.run(
        makeUpdateFilterLandingPageCommand({
          id: PAGE,
          expectedVersion: 2,
          prepared: { ...base, filters: [{ attributeKey: 'brand', values: ['makita'] }], filterSignature: 'brand=makita' },
        }),
      ),
    );
    expect(h.versions.every((v) => v.contentChangedAt.getTime() !== stamp.getTime())).toBe(true);
  });

  it('refuses a stale expectedVersion, records nothing and announces nothing', async () => {
    const h = await seeded();
    await expect(
      asSystem(() => h.bus.run(makeUpdateFilterLandingPageCommand({ id: PAGE, expectedVersion: 7, prepared: prepared({ code: 'x' }) }))),
    ).rejects.toMatchObject({ statusCode: 409, code: 'FILTER_LANDING_PAGE_VERSION_CONFLICT', details: { version: 1 } });
    expect(h.pages[0]).toMatchObject({ code: 'drills-bosch', version: 1 });
    expect(h.audits).toHaveLength(0);
    expect(h.events).toHaveLength(0);
  });

  it('answers 404 for a page that does not exist', async () => {
    const h = harness();
    await expect(
      asSystem(() => h.bus.run(makeUpdateFilterLandingPageCommand({ id: PAGE, expectedVersion: 1, prepared: prepared() }))),
    ).rejects.toMatchObject({ statusCode: 404, code: 'FILTER_LANDING_PAGE_NOT_FOUND' });
  });
});

describe('filter_landing_page.delete (218 T013)', () => {
  it('removes the page and its versions, records the page before, and announces it', async () => {
    const h = await seeded();
    await asSystem(() => h.bus.run(makeDeleteFilterLandingPageCommand({ id: PAGE })));
    expect(h.pages).toHaveLength(0);
    expect(h.versions).toHaveLength(0);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'filter_landing_page.delete',
      objectId: PAGE,
      stateBefore: { id: PAGE, code: 'drills-bosch', version: 1 },
      stateAfter: null,
    });
    expect(((h.audits[0]!['stateBefore'] as Record<string, unknown>)['languages'] as unknown[]).length).toBe(2);
    expect(filterLandingPagesChangedEventSchema.parse(h.events[0])).toMatchObject({ landingPageIds: [PAGE], categoryIds: [CATEGORY] });
  });

  it('answers 404 for a page that does not exist', async () => {
    const h = harness();
    await expect(asSystem(() => h.bus.run(makeDeleteFilterLandingPageCommand({ id: PAGE })))).rejects.toMatchObject({
      statusCode: 404,
      code: 'FILTER_LANDING_PAGE_NOT_FOUND',
    });
  });
});

describe('a refusal by a unique index', () => {
  it.each([
    ['filter_landing_pages_channel_category_signature_unique', 'FILTER_LANDING_PAGE_DUPLICATE_FILTERS', { holderId: null, code: 'holder_unknown' }],
    ['filter_landing_page_languages_slug_unique', 'FILTER_LANDING_PAGE_SLUG_TAKEN', { holderId: null, code: 'holder_unknown' }],
    ['filter_landing_pages_channel_code_unique', 'FILTER_LANDING_PAGE_CODE_TAKEN', { holderId: null }],
  ])('%s picks a sentence that names no holder', async (constraint, code, details) => {
    const em = {
      create: (entity: new () => object, data: object) => Object.assign(new entity(), data),
      persist: () => undefined,
      flush: async () => {
        throw new UniqueConstraintViolationException(new Error(`duplicate key value violates unique constraint "${constraint}"`));
      },
    } as unknown as EntityManager;
    const run = makeCreateFilterLandingPageCommand({ id: PAGE, prepared: prepared() }).run({ em } as never);
    await expect(run).rejects.toMatchObject({ statusCode: 409, code, details });
  });
});
