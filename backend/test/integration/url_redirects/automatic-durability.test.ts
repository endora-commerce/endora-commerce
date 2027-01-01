import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CMS_CONTENT_CHANGED_EVENT } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { cmsPageSeeder, confineReconcile, rulesLockHarness, type CmsPageSeeder } from './helpers.js';

/**
 * `specs/213-url-redirects/` T086a (US4 scenario 7; SC-006; review B3, S4) — automatic redirects
 * survive a lost change event. With the event dropped, a renamed CMS parent page still gets its
 * rules (and its child's) on the next periodic reconcile; with the subscriber running, the event
 * puts the type in `url_redirects:reconcile-pending:cms_page` and asks for one de-duplicated job
 * 2 s later, which drains it well within 60 s; two events inside that window both reach their rules
 * through the one job; ids a killed job left in the set are drained by the next one. A page whose
 * record Command cannot take `url_redirects:rules` within 5 s — an import holds it — is deferred:
 * nothing of it is written, its ids wait in the set, a drain is asked for 30 s later, and the move is
 * recorded then.
 *
 * T089a: the `cms_page` source says which pages a change may have moved. A block, template, hook or
 * assets change queues nothing; a page change that names its pages puts only those ids in the set,
 * and the drain reconciles them and their descendants; a page change that names none still puts
 * `*` there, and the drain reconciles every page.
 *
 * A recording queue stands in for BullMQ, and the test runs the job's drain itself, as the worker
 * would. The pending set lives under a key prefix of this file's own, so a parallel file's drain
 * cannot take its ids.
 *
 * Categories (T041b; ruling 2026-12-19): a category renamed with its change event dropped still gets
 * its rule on the next periodic reconcile; with the subscriber running, `category.updated.v1` puts
 * the category it names — not `*` — in `url_redirects:reconcile-pending:category`, and two events
 * naming two categories inside the 2 s window both reach their rules through the one job.
 *
 * The reconcile is confined to this file's channel, pages and categories (`confineReconcile`): the
 * database is shared, and a pass would otherwise read and record every category on every channel.
 */

interface RecordedJob {
  readonly name: string;
  readonly data: { entityType: string };
  readonly options: { delay?: number; deduplication?: { id: string } };
}

describe('url_redirects automatic redirects — a lost event loses no move (213 T086a)', () => {
  let h: BackendServerHandle;
  let pages: CmsPageSeeder;
  const jobs: RecordedJob[] = [];
  const queue = {
    add: async (name: string, data: { entityType: string }, options: RecordedJob['options']) => {
      jobs.push({ name, data, options });
      return {};
    },
    close: async () => undefined,
    upsertJobScheduler: async () => undefined,
  };
  const tag = randomUUID().slice(0, 8);
  const prefix = `url_redirects:test-${tag}:`;
  const channelId = randomUUID();
  const ids = {
    parent: randomUUID(),
    child: randomUUID(),
    one: randomUUID(),
    two: randomUUID(),
    left: randomUUID(),
    held: randomUUID(),
    namedParent: randomUUID(),
    namedChild: randomUUID(),
    unnamed: randomUUID(),
    whole: randomUUID(),
  };
  const categories = { dropped: randomUUID(), fast: randomUUID(), first: randomUUID(), second: randomUUID() };
  const slug = (name: string) => `${name}-${tag}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const reconcile = () =>
    h.container.resolve<{ periodic(): Promise<unknown>; drain(entityType: string): Promise<unknown> }>('urlRedirectReconcileService');

  /** The automatic rules of the channel, `source → entity`, sorted. */
  const automaticRules = async () =>
    (
      (await sql(
        `select source_path, target_entity_id from url_redirect_rules where origin = 'automatic' and sales_channel_id = ? order by source_path`,
        [channelId],
      )) as Array<{ source_path: string; target_entity_id: string }>
    ).map((row) => `${row.source_path} -> ${row.target_entity_id}`);

  const emitPageChange = (name: string) => emitChange({ kind: 'page', slugs: [name] });

  const emitChange = (change: Record<string, unknown>) =>
    h.eventBus.emit(CMS_CONTENT_CHANGED_EVENT as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      ...change,
    } as never);

  const pendingKey = (type = 'cms_page') => `${prefix}reconcile-pending:${type}`;

  /** A root category at a slug of this file's, active, with no key row: `/c/<slug>` on every channel. */
  const category = (id: string, name: string) =>
    sql(
      `insert into categories (id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
       values (?, '{"en-US":"Durability"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [id, slug(name)],
    );
  /** A Global key change by SQL, as a save whose change event was lost would leave it. */
  const renameCategory = (id: string, name: string) => sql(`update categories set slug = ?, updated_at = now() where id = ?`, [slug(name), id]);
  const emitCategoryChange = (event: string, categoryId: string) =>
    h.eventBus.emit(event as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId } as never);

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: prefix } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
       values (?, ?, '{"en-US":"213 durability"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
      [channelId, `urd-${tag}`],
    );
    confineReconcile(h, { channelIds: [channelId], ownIds: () => [...Object.values(ids), ...Object.values(categories)] });
    pages = cmsPageSeeder(h, [channelId]);
    await pages.page(ids.parent, slug('services'));
    await pages.page(ids.child, slug('consulting'), { parent: ids.parent });
    await pages.page(ids.one, slug('one'));
    await pages.page(ids.two, slug('two'));
    await pages.page(ids.left, slug('left'));
    await pages.page(ids.held, slug('held'));
    await pages.page(ids.namedParent, slug('named'));
    await pages.page(ids.namedChild, slug('named-child'), { parent: ids.namedParent });
    await pages.page(ids.unnamed, slug('unnamed'));
    await pages.page(ids.whole, slug('whole'));
    await category(categories.dropped, 'cat-dropped');
    await category(categories.fast, 'cat-fast');
    await category(categories.first, 'cat-first');
    await category(categories.second, 'cat-second');
    // The first observation of every page: known rows, no rule.
    await reconcile().periodic();
    expect(await automaticRules()).toEqual([]);
  });

  afterAll(async () => {
    if (h) {
      await pages.remove(Object.values(ids));
      // The reconcile is confined to this file's channel: deleting by channel below removes every rule and known row.
      const all = Object.values(categories);
      await sql(`delete from categories where id in (${all.map(() => '?').join(',')})`, all);
      await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channelId]);
      await sql(`delete from url_redirect_known_addresses where sales_channel_id = ?`, [channelId]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      const keys = await h.redis.keys(`${prefix}*`);
      if (keys.length > 0) await h.redis.del(keys);
      await teardownBackendServer(h);
    }
  });

  beforeEach(() => {
    jobs.length = 0;
  });

  it('records a renamed parent page and its child on the next periodic reconcile with the event dropped', async () => {
    await pages.rename(ids.parent, slug('services-new'));
    expect(jobs).toEqual([]);
    await reconcile().periodic();
    expect(await automaticRules()).toEqual(
      [`/${slug('services')} -> ${ids.parent}`, `/${slug('services')}/${slug('consulting')} -> ${ids.child}`].sort(),
    );
  });

  it('asks for one de-duplicated job 2 s after the change event, which records the move well within 60 s', async () => {
    const started = performance.now();
    await pages.rename(ids.one, slug('one-new'));
    emitPageChange(slug('one-new'));
    await vi.waitFor(() => expect(jobs).toHaveLength(1));
    expect(jobs[0]).toMatchObject({
      name: 'drain',
      data: { entityType: 'cms_page' },
      options: { delay: 2_000, deduplication: { id: 'reconcile:cms_page' } },
    });
    expect(await h.redis.smembers(`${prefix}reconcile-pending:cms_page`)).not.toEqual([]);
    await reconcile().drain('cms_page');
    const elapsed = performance.now() - started + (jobs[0]!.options.delay ?? 0);
    expect(await automaticRules()).toContain(`/${slug('one')} -> ${ids.one}`);
    expect(elapsed).toBeLessThan(60_000);
    expect(await h.redis.scard(`${prefix}reconcile-pending:cms_page`)).toBe(0);
  });

  it('records both moves when two events arrive inside the 2 s window, through one job', async () => {
    await pages.rename(ids.one, slug('one-third'));
    emitPageChange(slug('one-third'));
    await pages.rename(ids.two, slug('two-new'));
    emitPageChange(slug('two-new'));
    await vi.waitFor(() => expect(jobs).toHaveLength(2));
    expect(new Set(jobs.map((job) => job.options.deduplication?.id))).toEqual(new Set(['reconcile:cms_page']));
    await reconcile().drain('cms_page');
    const rules = await automaticRules();
    expect(rules).toContain(`/${slug('one-new')} -> ${ids.one}`);
    expect(rules).toContain(`/${slug('two')} -> ${ids.two}`);
  });

  it('drains the ids a killed job left in the set with the next job', async () => {
    await pages.rename(ids.left, slug('left-new'));
    // What a job killed after the event left: the id in the set, and no job running for it.
    await h.redis.sadd(`${prefix}reconcile-pending:cms_page`, ids.left);
    await reconcile().drain('cms_page');
    expect(await automaticRules()).toContain(`/${slug('left')} -> ${ids.left}`);
    expect(await h.redis.scard(`${prefix}reconcile-pending:cms_page`)).toBe(0);
  });

  it('defers a page while a change in bulk holds the rules, asks for a retry, and records the move on it', async () => {
    await pages.rename(ids.held, slug('held-new'));
    const report = (await rulesLockHarness(h).heldThroughout(() => reconcile().periodic(), 20_000)) as { deferred: number } | 'still waiting';
    expect(report).not.toBe('still waiting');
    expect((report as { deferred: number }).deferred).toBeGreaterThanOrEqual(1);
    expect(await automaticRules()).not.toContain(`/${slug('held')} -> ${ids.held}`);
    expect(await h.redis.smembers(`${prefix}reconcile-pending:cms_page`)).toContain(ids.held);
    expect(jobs).toContainEqual(
      expect.objectContaining({ name: 'drain', options: expect.objectContaining({ delay: 30_000, deduplication: expect.objectContaining({ id: 'reconcile:cms_page' }) }) }),
    );
    // The retry, once the rules are free.
    await reconcile().drain('cms_page');
    expect(await automaticRules()).toContain(`/${slug('held')} -> ${ids.held}`);
  }, 60_000);

  // T089a: the owner's source says which pages an event may have moved.
  it('queues no cms_page reconcile for a block, template, hook or assets change', async () => {
    const changes = [
      { kind: 'block', codes: ['footer'] },
      { kind: 'template' },
      { kind: 'hook', codes: ['header'] },
      { kind: 'assets', assetIds: [randomUUID()] },
    ];
    // Dispatched in a bus scope, which awaits every handler — the subscriber has answered by now.
    await h.eventBus.run(async () => {
      for (const change of changes) emitChange(change);
    });
    expect(jobs).toEqual([]);
    expect(await h.redis.scard(pendingKey())).toBe(0);
  });

  it('reconciles only the named page and its descendants for a page change that names its pages', async () => {
    await pages.rename(ids.namedParent, slug('named-new'));
    await pages.rename(ids.unnamed, slug('unnamed-new'));
    emitChange({ kind: 'page', slugs: [slug('named-new')], pageIds: [ids.namedParent] });
    await vi.waitFor(() => expect(jobs).toHaveLength(1));
    expect(await h.redis.smembers(pendingKey())).toEqual([ids.namedParent]);
    await reconcile().drain('cms_page');
    const rules = await automaticRules();
    expect(rules).toContain(`/${slug('named')} -> ${ids.namedParent}`);
    expect(rules).toContain(`/${slug('named')}/${slug('named-child')} -> ${ids.namedChild}`);
    expect(rules).not.toContain(`/${slug('unnamed')} -> ${ids.unnamed}`);
    // The page no event named is the periodic pass's.
    await reconcile().periodic();
    expect(await automaticRules()).toContain(`/${slug('unnamed')} -> ${ids.unnamed}`);
  });

  it('reconciles every page for a page change that names no page', async () => {
    await pages.rename(ids.whole, slug('whole-new'));
    emitPageChange(slug('whole-new'));
    await vi.waitFor(() => expect(jobs).toHaveLength(1));
    expect(await h.redis.smembers(pendingKey())).toEqual(['*']);
    await reconcile().drain('cms_page');
    expect(await automaticRules()).toContain(`/${slug('whole')} -> ${ids.whole}`);
    expect(await h.redis.scard(pendingKey())).toBe(0);
  });

  // T041b: the same durability for categories.
  it('records a renamed category on the next periodic reconcile with the event dropped', async () => {
    await renameCategory(categories.dropped, 'cat-dropped-new');
    expect(jobs).toEqual([]);
    await reconcile().periodic();
    expect(await automaticRules()).toContain(`/c/${slug('cat-dropped')} -> ${categories.dropped}`);
  });

  it('puts the category a change event names in the pending set and records its move through the job, well within 60 s', async () => {
    const started = performance.now();
    await renameCategory(categories.fast, 'cat-fast-new');
    emitCategoryChange('category.updated.v1', categories.fast);
    await vi.waitFor(() => expect(jobs).toHaveLength(1));
    expect(jobs[0]).toMatchObject({
      name: 'drain',
      data: { entityType: 'category' },
      options: { delay: 2_000, deduplication: { id: 'reconcile:category' } },
    });
    expect(await h.redis.smembers(pendingKey('category'))).toEqual([categories.fast]);
    await reconcile().drain('category');
    const elapsed = performance.now() - started + (jobs[0]!.options.delay ?? 0);
    expect(await automaticRules()).toContain(`/c/${slug('cat-fast')} -> ${categories.fast}`);
    expect(elapsed).toBeLessThan(60_000);
    expect(await h.redis.scard(pendingKey('category'))).toBe(0);
  });

  it('records both category moves when two events naming different categories arrive inside the 2 s window, through one job', async () => {
    await renameCategory(categories.first, 'cat-first-new');
    emitCategoryChange('category.updated.v1', categories.first);
    // A Channel or Channel × language key change emits this one alone (spec 214 §5).
    await renameCategory(categories.second, 'cat-second-new');
    emitCategoryChange('category.url_keys.updated.v1', categories.second);
    await vi.waitFor(() => expect(jobs).toHaveLength(2));
    expect(new Set(jobs.map((job) => job.options.deduplication?.id))).toEqual(new Set(['reconcile:category']));
    expect(new Set(await h.redis.smembers(pendingKey('category')))).toEqual(new Set([categories.first, categories.second]));
    await reconcile().drain('category');
    const rules = await automaticRules();
    expect(rules).toContain(`/c/${slug('cat-first')} -> ${categories.first}`);
    expect(rules).toContain(`/c/${slug('cat-second')} -> ${categories.second}`);
    expect(await h.redis.scard(pendingKey('category'))).toBe(0);
  });
});
