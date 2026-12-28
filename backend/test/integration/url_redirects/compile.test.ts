import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BLOG_CONTENT_CHANGED_EVENT, CMS_CONTENT_CHANGED_EVENT, matchRedirect, type CompiledRedirectMap } from '@endora-commerce/contracts';
import { PublicationWindowSweep } from '../../../../packages/modules/catalog/dist/backend/services/publication-window-sweep.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T036 — what triggers a compile, and what a compile makes of an entity
 * target. Rule Commands and the owners' change events each ask for one de-duplicated compile per
 * affected channel on `url_redirects.compile` (a recording queue stands in for BullMQ here); a
 * product key change moves the rule's target to the new key (US1 scenario 2); a product taken out
 * of the channel leaves the public map (US1 scenario 7); a blog post reaches it once published.
 *
 * The category triggers (`category.updated.v1`, `category.url_keys.updated.v1`, created, deleted)
 * are catalog's `category` address source's `changeEvents` (T041b; spec 214 §7.1): each asks for a
 * compile of every channel, as the other owners' events do, since none names a channel.
 */

interface RecordedJob {
  readonly name: string;
  readonly data: { channelId: string };
  readonly options: { delay?: number; deduplication?: { id: string } };
}

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';

describe('url_redirects compile triggers and entity targets (213 T036)', () => {
  let h: BackendServerHandle;
  const jobs: RecordedJob[] = [];
  const queue = {
    add: async (name: string, data: { channelId: string }, options: RecordedJob['options']) => {
      jobs.push({ name, data, options });
      return { id: options.deduplication?.id };
    },
    close: async () => undefined,
  };
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const productId = randomUUID();
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  let allChannels: string[];
  const postIds: string[] = [];

  const service = () =>
    h.container.resolve<{
      compile(channelId: string): Promise<unknown>;
      publicMap(channelId: string): Promise<CompiledRedirectMap>;
      lazySet(channelId: string): Promise<CompiledRedirectMap>;
    }>('urlRedirectCompileService');

  /** The channels the recorded jobs ask for, once each — what de-duplication leaves in the queue. */
  const queued = () => [...new Set(jobs.map((job) => job.options.deduplication?.id))].sort();
  const dedupIds = (ids: readonly string[]) => ids.map((id) => `compile:${id}`).sort();

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: queue } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 compile"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelX, `urk-${tag}`],
    );
    // The channel prefixes its default language (the column default), so a language-less entity
    // rule answers `/en/…`.
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Compile product', null, now(), now())`,
      [productId, `URK-${tag}`.toUpperCase(), `first-key-${tag}`],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelX, productId]);
    allChannels = ((await sql(`select id::text as id from sales_channels`)) as Array<{ id: string }>).map((row) => row.id);
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channelX]);
      for (const id of postIds) {
        await sql(`delete from blog_post_languages where blog_post_id = ?`, [id]);
        await sql(`delete from blog_post_sales_channels where blog_post_id = ?`, [id]);
        await sql(`delete from blog_posts where id = ?`, [id]);
      }
      await sql(`delete from sales_channel_products where product_id = ?`, [productId]);
      await sql(`delete from products where id = ?`, [productId]);
      await sql(`delete from sales_channels where id = ?`, [channelX]);
      await teardownBackendServer(h);
    }
  });

  beforeEach(() => {
    jobs.length = 0;
  });

  const createRule = async (payload: Record<string, unknown>) => {
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/rules`, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  it('asks for one delayed, de-duplicated compile of the rule channel after a rule Command', async () => {
    await createRule({
      salesChannelId: channelX,
      languageCode: null,
      matchType: 'exact',
      source: `/rule-a-${tag}`,
      target: { kind: 'path', path: `/to-${tag}` },
    });
    await vi.waitFor(() => expect(queued()).toEqual(dedupIds([channelX])));
    expect(jobs[0]).toMatchObject({ name: 'compile', data: { channelId: channelX }, options: { delay: 2_000 } });
  });

  it('asks for every channel after an all-channels rule Command', async () => {
    await createRule({
      salesChannelId: null,
      languageCode: null,
      matchType: 'exact',
      source: `/rule-all-${tag}`,
      target: { kind: 'path', path: `/to-${tag}` },
    });
    await vi.waitFor(() => expect(queued()).toEqual(dedupIds(allChannels)));
  });

  it.each([
    ['product.updated.v1', { productId, urlKeys: [] }],
    ['product.created.v1', { productId }],
    ['product.archived.v1', { productId }],
    [CMS_CONTENT_CHANGED_EVENT, { kind: 'page', id: randomUUID() }],
    [BLOG_CONTENT_CHANGED_EVENT, { salesChannelIds: [channelX] }],
    ['category.updated.v1', { categoryId: randomUUID() }],
    ['category.url_keys.updated.v1', { categoryId: randomUUID() }],
    ['category.created.v1', { categoryId: randomUUID() }],
    ['category.deleted.v1', { categoryId: randomUUID() }],
    ['sales_channels.lifecycle_changed', { channelCode: `urk-${tag}`, invalidateAll: false }],
    ['sales_channels.identity_changed', { channelCode: `urk-${tag}` }],
  ])('asks for a compile of every channel after %s, once per channel however often it arrives', async (event, payload) => {
    for (let i = 0; i < 3; i++) {
      h.eventBus.emit(event as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...payload } as never);
    }
    // All three, not only the first: a late one would be recorded in the next test.
    await vi.waitFor(() => expect(jobs).toHaveLength(3 * allChannels.length));
    expect(queued()).toEqual(dedupIds(allChannels));
  });

  it('asks for the named channel only after a membership change no address source names, and queues no reconcile', async () => {
    // The composition before T041c: no source lists `sales_channels.membership_changed`. The category
    // source's list is read when the event arrives, so taking the event out of it for this case
    // leaves only url_redirects' own membership subscription to answer.
    const registry = h.container.resolve<{ registered(): ReadonlyArray<{ source: { changeEvents: readonly string[] } }> }>('urlAddressSourceRegistry');
    const naming = registry.registered().filter(({ source }) => source.changeEvents.includes('sales_channels.membership_changed'));
    const scheduler = h.container.resolve<{ changed(entityType: string, ids?: readonly string[]): Promise<void> }>('urlRedirectReconcileScheduler');
    const originalChanged = scheduler.changed;
    const reconcileAsks: string[] = [];
    scheduler.changed = async (entityType: string) => {
      reconcileAsks.push(entityType);
    };
    const saved = naming.map(({ source }) => [source, source.changeEvents] as const);
    for (const [source, events] of saved) source.changeEvents = events.filter((event) => event !== 'sales_channels.membership_changed');
    try {
      expect(registry.registered().some(({ source }) => source.changeEvents.includes('sales_channels.membership_changed'))).toBe(false);
      for (const entityType of ['product', 'category']) {
        jobs.length = 0;
        h.eventBus.emit('sales_channels.membership_changed' as never, {
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          channelId: channelX,
          entityType,
          entityId: randomUUID(),
          op: 'add',
        } as never);
        await vi.waitFor(() => expect(queued()).toEqual(dedupIds([channelX])));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(queued()).toEqual(dedupIds([channelX]));
      }
      expect(reconcileAsks).toEqual([]);
    } finally {
      for (const [source, events] of saved) source.changeEvents = events;
      scheduler.changed = originalChanged;
      jobs.length = 0;
    }
  });

  it('asks for the named channel after a membership change and the changed settings channels', async () => {
    h.eventBus.emit('sales_channels.membership_changed' as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      channelId: channelX,
      entityType: 'product',
      entityId: productId,
      op: 'remove',
    } as never);
    await vi.waitFor(() => expect(queued()).toEqual(dedupIds([channelX])));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(queued()).toEqual(dedupIds([channelX]));
    // A category's membership too, although the category address source names the event (T041c):
    // it changes what that one channel shows, so it compiles that channel and no other.
    jobs.length = 0;
    h.eventBus.emit('sales_channels.membership_changed' as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      channelId: channelX,
      entityType: 'category',
      entityId: randomUUID(),
      op: 'add',
    } as never);
    await vi.waitFor(() => expect(queued()).toEqual(dedupIds([channelX])));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(queued()).toEqual(dedupIds([channelX]));
    jobs.length = 0;
    h.eventBus.emit('settings.value_changed' as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      settingCode: 'url_redirects.case_sensitive',
      salesChannelIds: [channelX],
      globalValueUpdated: false,
      valueType: 'boolean',
    } as never);
    await vi.waitFor(() => expect(queued()).toEqual(dedupIds([channelX])));
    jobs.length = 0;
    h.eventBus.emit('settings.value_changed' as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      settingCode: 'catalog.something_unrelated',
      salesChannelIds: [channelX],
      globalValueUpdated: true,
      valueType: 'boolean',
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(jobs).toEqual([]);
  });

  it('compiles nothing after a product change that moves no address, and every channel after one that may (T144)', async () => {
    const announce = (changedFields: string[]) =>
      h.eventBus.emit('product.updated.v1' as never, {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        productId,
        changedFields,
      } as never);
    announce(['name', 'description', 'media']);
    // Events are dispatched in order: a compile the first one had asked for would be every channel's.
    h.eventBus.emit('sales_channels.membership_changed' as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      entityType: 'product',
      entityId: productId,
      channelId: channelX,
      op: 'add',
    } as never);
    await vi.waitFor(() => expect(queued()).toEqual(dedupIds([channelX])));
    jobs.length = 0;
    announce(['urlKeys']);
    await vi.waitFor(() => expect(queued()).toEqual(dedupIds(allChannels)));
  });

  it('takes a product whose publication window closes out of the public map, through the catalog sweep (T145)', async () => {
    const ruleId = await createRule({
      salesChannelId: channelX,
      languageCode: null,
      matchType: 'exact',
      source: `/window-${tag}`,
      target: { kind: 'entity', entityType: 'product', entityId: productId },
    });
    await service().compile(channelX);
    const request = { rawPath: `/window-${tag}`, search: '', language: null };
    expect(matchRedirect(await service().publicMap(channelX), request)).toMatchObject({ ruleId });
    jobs.length = 0;

    const now = Date.now();
    await sql(`update products set publish_until = ? where id = ?`, [new Date(now - 60_000), productId]);
    try {
      const sweep = new PublicationWindowSweep(
        () => h.em() as never,
        { get: async () => String(now - 120_000), set: async () => 'OK' } as never,
        (event) => h.eventBus.emit('product.updated.v1' as never, event as never),
      );
      expect((await sweep.sweep(new Date(now))).productIds).toContain(productId);
      await vi.waitFor(() => expect(queued()).toEqual(dedupIds(allChannels)));
      await service().compile(channelX);
      expect(matchRedirect(await service().publicMap(channelX), request)).toBeNull();
    } finally {
      await sql(`update products set publish_until = null where id = ?`, [productId]);
    }
  });

  it('follows a product key change and drops a product taken out of the channel from the public map', async () => {
    const ruleId = await createRule({
      salesChannelId: channelX,
      languageCode: null,
      matchType: 'exact',
      source: `/legacy-product-${tag}`,
      target: { kind: 'entity', entityType: 'product', entityId: productId },
    });
    await service().compile(channelX);
    const request = { rawPath: `/legacy-product-${tag}`, search: '', language: null };
    expect(matchRedirect(await service().publicMap(channelX), request)).toMatchObject({ ruleId, location: `/en/p/first-key-${tag}` });

    await sql(`update products set slug = ? where id = ?`, [`second-key-${tag}`, productId]);
    await service().compile(channelX);
    expect(matchRedirect(await service().publicMap(channelX), request)).toMatchObject({ ruleId, location: `/en/p/second-key-${tag}` });

    await sql(`delete from sales_channel_products where product_id = ? and sales_channel_id = ?`, [productId, channelX]);
    await service().compile(channelX);
    const map = await service().publicMap(channelX);
    expect(matchRedirect(map, request)).toBeNull();
    expect(JSON.stringify(map)).not.toContain(ruleId);
    expect(matchRedirect(await service().lazySet(channelX), request)).toMatchObject({ kind: 'entity', entityId: productId });
  });

  it('resolves a rule to a blog post once the post is published, with no other trigger', async () => {
    const blog = async (method: 'POST' | 'GET', path: string, payload?: Record<string, unknown>) => {
      const res = await h.app.inject({ method, url: `/api/v1/admin/blog/posts${path}`, cookies: ADMIN, ...(payload ? { payload } : {}) });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return (res.json() as { data: { id: string; version: number } }).data;
    };
    /** What the compile worker does with the jobs asked for. */
    const runQueued = async () => {
      for (const { data } of jobs.splice(0)) await service().compile(data.channelId);
    };
    const { id } = await blog('POST', '', {
      name: { 'en-US': 'Compile post' },
      slug: `compile-post-${tag}`,
      salesChannelIds: [channelX],
      languages: ['en-US'],
      categoryIds: [],
    });
    postIds.push(id);
    const ruleId = await createRule({
      salesChannelId: channelX,
      languageCode: null,
      matchType: 'exact',
      source: `/legacy-post-${tag}`,
      target: { kind: 'entity', entityType: 'blog_post', entityId: id },
    });
    await vi.waitFor(() => expect(queued()).toContain(`compile:${channelX}`));
    await runQueued();
    const request = { rawPath: `/legacy-post-${tag}`, search: '', language: null };
    expect(matchRedirect(await service().publicMap(channelX), request)).toBeNull();

    jobs.length = 0;
    await blog('POST', `/${id}/publish`, { version: (await blog('GET', `/${id}`)).version });
    await vi.waitFor(() => expect(queued()).toContain(`compile:${channelX}`));
    await runQueued();
    expect(matchRedirect(await service().publicMap(channelX), request)).toMatchObject({
      ruleId,
      location: expect.stringMatching(new RegExp(`/compile-post-${tag}$`)),
    });
  });

  it('records the compile in the channel state and keeps the revision for an unchanged public map', async () => {
    await service().compile(channelX);
    const [first] = (await sql(`select revision, public_hash, warnings from url_redirect_channel_states where sales_channel_id = ?`, [channelX])) as Array<{
      revision: string;
      public_hash: string;
      warnings: Array<{ ruleId: string; code: string }>;
    }>;
    expect(first).toBeDefined();
    await service().compile(channelX);
    const [second] = (await sql(`select revision, public_hash from url_redirect_channel_states where sales_channel_id = ?`, [channelX])) as Array<{
      revision: string;
      public_hash: string;
    }>;
    expect(second).toEqual({ revision: first!.revision, public_hash: first!.public_hash });
    expect(first!.warnings).toContainEqual(expect.objectContaining({ code: 'target_unavailable' }));
  });

  it('answers the empty map at revision 0 for an unknown channel and an inactive one', async () => {
    const inactive = randomUUID();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 inactive"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, now(), now())`,
      [inactive, `urk-off-${tag}`],
    );
    try {
      await createRule({ salesChannelId: null, languageCode: null, matchType: 'exact', source: `/rule-inactive-${tag}`, target: { kind: 'path', path: `/to-${tag}` } });
      for (const channelId of [randomUUID(), inactive]) {
        for (const map of [await service().publicMap(channelId), await service().lazySet(channelId)]) {
          expect(map).toMatchObject({ channelId, revision: 0, targets: [], exact: {}, patterns: {}, prefixes: {} });
          expect(map.rules.id).toEqual([]);
        }
      }
    } finally {
      await sql(`delete from sales_channels where id = ?`, [inactive]);
    }
  });
});
