import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEO_META_CHANGED_EVENT, seoMetaChangedEventSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SeoMetaSheetFixture, inherit, set } from '../../helpers/seo-meta-sheet-fixture.js';

/**
 * Spec 216 (FR-024 – FR-026, FR-047, FR-063 – FR-066; `data-model.md` §2 – §3) — what an import of
 * the SEO metadata sheet writes: the overrides, one audit entry, one import row and one item per
 * changed override in a single transaction, and one announcement of the pages after it.
 */
describe('seo_meta_override.import', () => {
  let h: BackendServerHandle;
  let f: SeoMetaSheetFixture;

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new SeoMetaSheetFixture(h);
  });
  beforeEach(async () => f.reset());
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await f?.cleanup();
    await teardownBackendServer(h);
  });

  /** What was emitted, announcements of the changed pages apart from everything else. */
  function emitted(): { pages: () => string[][]; others: () => string[] } {
    const spy = vi.spyOn(h.container.cradle['eventBus'] as { emit: (name: string, payload: unknown) => void }, 'emit');
    return {
      pages: () =>
        spy.mock.calls.filter(([name]) => name === SEO_META_CHANGED_EVENT).map(([, payload]) => seoMetaChangedEventSchema.parse(payload).targets.map((t) => t.entityId)),
      others: () => spy.mock.calls.map(([name]) => name).filter((name) => name !== SEO_META_CHANGED_EVENT),
    };
  }

  it('creates, updates and removes overrides, keeping a value the file does not name', async () => {
    const [created, updated, removed, kept, same] = (await f.categories(5)) as [string, string, string, string, string];
    const updatedId = await f.override(updated, { title: 'Old', og_image_url: '/a.png' });
    await f.override(removed, { title: 'Old' });
    await f.override(kept, { title: 'Old', og_image_url: '/a.png' });
    await f.override(same, { title: 'Same' });
    const events = emitted();

    const report = await f.import(
      [
        f.row(created, { title: set('New'), description: set('Text') }),
        f.row(updated, { title: set('New') }),
        f.row(removed, { title: inherit }),
        f.row(kept, { title: inherit }),
        f.row(same, { title: set('Same') }),
        f.row(randomUUID(), { title: set('x') }),
      ],
      { fileName: 'seo.csv' },
    );

    const outcomes = { created: 1, updated: 2, removed: 1, unchanged: 1, refused: 1 };
    expect(report).toMatchObject({ dryRun: false, outcomes, errors: [{ index: 5, code: 'not_found' }] });
    const importId = report.importId!;
    expect(await f.overridesOf(created)).toMatchObject([{ locale: 'pl-PL', title: 'New', description: 'Text' }]);
    expect(await f.overridesOf(updated)).toMatchObject([{ id: updatedId, title: 'New', og_image_url: '/a.png' }]);
    expect(await f.overridesOf(removed)).toEqual([]);
    expect(await f.overridesOf(kept)).toMatchObject([{ title: null, og_image_url: '/a.png' }]);

    expect(await f.sql(`select id, file_name, counts, revertible, undo_status, reverted_at from seo_meta_imports`)).toEqual([
      { id: importId, file_name: 'seo.csv', counts: outcomes, revertible: true, undo_status: 'none', reverted_at: null },
    ]);
    expect(await f.audit('seo_meta_override.import')).toEqual([{ object_id: importId, state_before: null, state_after: { importId, ...outcomes } }]);

    // Each item holds the override's whole state, its address included.
    const state = (entityId: string, values: Record<string, unknown>) => ({
      entityType: 'category', entityId, channelId: null, locale: 'pl-PL',
      title: null, description: null, ogTitle: null, ogDescription: null, ogImageUrl: null, robots: null, canonical: null, ...values,
    });
    const items = await f.items(importId);
    expect(items.map((item) => item.ordinal)).toEqual([0, 1, 2, 3]);
    expect(items.map((item) => [item.before, item.after])).toEqual([
      [null, state(created, { title: 'New', description: 'Text' })],
      [state(updated, { title: 'Old', ogImageUrl: '/a.png' }), state(updated, { title: 'New', ogImageUrl: '/a.png' })],
      [state(removed, { title: 'Old' }), null],
      [state(kept, { title: 'Old', ogImageUrl: '/a.png' }), state(kept, { ogImageUrl: '/a.png' })],
    ]);
    expect(items[1]!.override_id).toBe(updatedId);

    // The pages that changed, once each, through the editor's own signal, and nothing else: search
    // indexes no SEO field.
    expect(events.pages()).toEqual([[created, updated, removed, kept]]);
    expect(events.others()).toEqual([]);
  });

  it('writes nothing on a dry run, nor when nothing changes', async () => {
    const [id] = (await f.categories(1)) as [string];
    await f.override(id, { title: 'Same' });
    const events = emitted();
    const dry = await f.import([f.row(id, { title: set('New') })], { dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, importId: null, outcomes: { updated: 1 } });
    const same = await f.import([f.row(id, { title: set('Same') })]);
    expect(same).toMatchObject({ dryRun: false, importId: null, outcomes: { unchanged: 1 } });
    expect(await f.overridesOf(id)).toMatchObject([{ title: 'Same' }]);
    expect(await f.sql(`select id from seo_meta_imports`)).toEqual([]);
    expect(await f.audit('seo_meta_override.import')).toEqual([]);
    expect(events.pages()).toEqual([]);
  });

  it('keeps apart two overrides of one page whose languages differ only in case', async () => {
    const [id] = (await f.categories(1)) as [string];
    await f.override(id, { title: 'A' }, 'pl-PL');
    await f.override(id, { title: 'B' }, 'pl-pl');
    const report = await f.import([f.row(id, { title: set('A') }, 'pl-PL'), f.row(id, { title: set('C') }, 'pl-pl')]);
    expect(report.outcomes).toMatchObject({ updated: 1, unchanged: 1 });
    const titles = Object.fromEntries((await f.overridesOf(id)).map((o) => [o.locale, o.title]));
    expect(titles).toEqual({ 'pl-PL': 'A', 'pl-pl': 'C' });
  });

  it('leaves nothing behind when the Command fails, and announces nothing', async () => {
    const [id] = (await f.categories(1)) as [string];
    await f.sql(`alter table seo_meta_import_items add constraint t216_refuse check (locale <> 'pl-PL')`);
    const delivered: unknown[] = [];
    const bus = h.container.cradle['eventBus'] as { on: (name: string, handler: (p: unknown) => void) => () => void };
    const off = bus.on(SEO_META_CHANGED_EVENT, (payload) => void delivered.push(payload));
    try {
      await expect(f.import([f.row(id, { title: set('New') })])).rejects.toThrow();
    } finally {
      if (typeof off === 'function') off();
      await f.sql(`alter table seo_meta_import_items drop constraint t216_refuse`);
    }
    expect(await f.overridesOf(id)).toEqual([]);
    expect(await f.sql(`select id from seo_meta_imports`)).toEqual([]);
    expect(await f.audit('seo_meta_override.import')).toEqual([]);
    expect(delivered).toEqual([]);
  });

  it('writes 2 500 overrides and announces them in events of at most 1 000 pages', async () => {
    const ids = await f.categories(2_500);
    const events = emitted();
    const report = await f.import(ids.map((id, i) => f.row(id, { title: set(`T${i}`) })));
    expect(report.outcomes.created).toBe(2_500);
    expect(await f.sql(`select count(*)::int as n from seo_meta_import_items where import_id = ?`, [report.importId])).toEqual([{ n: 2_500 }]);
    expect(events.pages().map((chunk) => chunk.length)).toEqual([1_000, 1_000, 500]);
    expect(new Set(events.pages().flat())).toEqual(new Set(ids));
  });

  it('keeps what an undo needs for the 20 most recent imports only', async () => {
    const [id] = (await f.categories(1)) as [string];
    const imports: string[] = [];
    for (let i = 0; i < 21; i += 1) imports.push((await f.import([f.row(id, { title: set(`T${i}`) })])).importId!);
    const rows = await f.sql<{ id: string; revertible: boolean; items: number }>(
      `select i.id, i.revertible, (select count(*)::int from seo_meta_import_items t where t.import_id = i.id) as items
         from seo_meta_imports i order by i.created_at`,
    );
    expect(rows.map((r) => r.id)).toEqual(imports);
    expect(rows[0]).toMatchObject({ revertible: false, items: 0 });
    expect(rows.slice(1).every((r) => r.revertible && r.items === 1)).toBe(true);
  });

  it('keeps 255 characters of a file name, as the request counts them, and never half a character', async () => {
    const [first, second] = (await f.categories(2)) as [string, string];
    await f.import([f.row(first, { title: set('New') })], { fileName: '😀'.repeat(255) });
    await f.import([f.row(second, { title: set('New') })], { fileName: 'a'.repeat(254) + '😀b' });
    const names = await f.sql<{ file_name: string }>(`select file_name from seo_meta_imports order by created_at`);
    expect(names.map((row) => row.file_name)).toEqual(['😀'.repeat(255), 'a'.repeat(254) + '😀']);
  });
});
