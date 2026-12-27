import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CatalogBulkImportPort, UrlAddressSource } from '@endora-commerce/contracts';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { confineReconcile } from './helpers.js';

/**
 * `specs/213-url-redirects/` T041c — a categories bulk import ends in one pass of the category
 * reconcile over the channel it touched, not one per category.
 *
 * Every category the import creates under a parent takes the parent's channels
 * (`copyMemberships`), so each emits a category `sales_channels.membership_changed`, for which the
 * category source's `changedIds` answers that channel (issue #2966). The module collects them and asks once per commit
 * for the type's drain and for a compile (issue #3196); every drain job carries the
 * type's one de-duplication id, so the queue holds one job (and at most one more queued behind a
 * running one, `keepLastIfActive`). The test records the jobs and runs each distinct one the way the
 * worker would, then counts the passes: the category source's `listAddresses` asked for a
 * first page of the file's channel.
 *
 * The reconcile is confined to this file's channel and categories (`confineReconcile`).
 */

const ROWS = 200;

describe('213 T041c — a categories bulk import ends in one category pass over its channel', () => {
  let h: BackendServerHandle;
  const jobs: Array<{ name: string; data: { entityType: string }; options: { deduplication?: { id: string } } }> = [];
  const queue = {
    add: async (name: string, data: { entityType: string }, options: { deduplication?: { id: string } }) => {
      jobs.push({ name, data, options });
      return {};
    },
    close: async () => undefined,
    upsertJobScheduler: async () => undefined,
  };
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const prefix = `url_redirects:test-t041c-bulk-${tag}:`;
  const channel = { id: randomUUID(), code: `t041cb-${tag}` };
  const parent = { id: randomUUID(), slug: `t041cb-${tag}-parent` };
  const childSlug = (i: number) => `t041cb-${tag}-c${String(i).padStart(3, '0')}`;
  const mine = new Set<string>([parent.id]);
  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: prefix } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, prefix_default_language, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 T041c bulk"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channel.id, channel.code],
    );
    await sql(
      `insert into categories (id, parent_category_id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
       values (?, null, '{"en-US":"Parent"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [parent.id, parent.slug],
    );
    // The parent is on this file's channel only, so the imported children are copied there and nowhere else.
    await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channel.id, parent.id]);
    confineReconcile(h, { channelIds: [channel.id], ownIds: () => mine });
  });

  afterAll(async () => {
    if (!h) return;
    const keys = await h.redis.keys(`${prefix}*`);
    if (keys.length > 0) await h.redis.del(keys);
    const all = [...mine];
    await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from url_redirect_known_addresses where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from url_redirect_known_addresses where entity_type = 'category' and entity_id = any(?::uuid[])`, [`{${all.join(',')}}`]);
    await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from sales_channel_categories where category_id = any(?::uuid[])`, [`{${all.join(',')}}`]);
    await sql(`delete from sales_channel_categories where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from category_url_keys where category_id = any(?::uuid[])`, [`{${all.join(',')}}`]);
    await sql(`delete from categories where parent_category_id = ?`, [parent.id]);
    await sql(`delete from categories where id = ?`, [parent.id]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it(`${ROWS} categories: the import asks once for its channel and once for a compile, and the drain runs one pass, on that channel alone`, async () => {
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const scheduler = cradle['urlRedirectReconcileScheduler'] as { changed(entityType: string, ids?: readonly string[]): Promise<void> };
    const reconcile = cradle['urlRedirectReconcileService'] as { drain(entityType: string): Promise<unknown> };
    const source = (cradle['urlAddressSourceRegistry'] as { lookup(type: string): { source: UrlAddressSource } | null }).lookup('category')!.source;

    // Whatever is pending from the harness's boot, drained before the import.
    await h.redis.sadd(`${prefix}reconcile-pending:category`, '*');
    await reconcile.drain('category');
    jobs.length = 0;

    // Count the asks, and the passes: a first page of a channel.
    const asks: Array<readonly string[] | undefined> = [];
    const changed = scheduler.changed.bind(scheduler);
    scheduler.changed = async (entityType, ids) => {
      if (entityType === 'category') asks.push(ids);
      return changed(entityType, ids);
    };
    const compiler = cradle['urlRedirectCompileScheduler'] as { schedule(channelIds: readonly string[] | null): Promise<void> };
    const compileAsks: Array<readonly string[] | null> = [];
    const schedule = compiler.schedule.bind(compiler);
    compiler.schedule = async (channelIds) => {
      compileAsks.push(channelIds);
      return schedule(channelIds);
    };
    const passes: string[] = [];
    const list = source.listAddresses!.bind(source);
    (source as { listAddresses: typeof list }).listAddresses = async (channelId, cursor, limit) => {
      if (cursor === null) passes.push(channelId);
      return list(channelId, cursor, limit);
    };

    try {
      const port = cradle['catalogBulkImportPort'] as CatalogBulkImportPort;
      const report = await withSystemScope('213 T041c — categories bulk import', () =>
        port.importCategories(
          Array.from({ length: ROWS }, (_, i) => ({ slug: childSlug(i), parentSlug: parent.slug, name: { 'en-US': `Child ${i}` } })),
        ),
      );
      expect(report.errors).toEqual([]);
      const created = await sql<Array<{ id: string }>>(`select id::text as id from categories where parent_category_id = ?`, [parent.id]);
      expect(created).toHaveLength(ROWS);
      for (const row of created) mine.add(row.id);

      // Every created category announces its membership change; the commit asks once for all of them.
      await vi.waitFor(() => expect(compileAsks.length).toBeGreaterThan(0), { timeout: 10_000 });
      expect(asks).toHaveLength(1);
      expect(asks[0]).toContain(`channel:${channel.id}`);
      expect(asks[0]).not.toContain('*');
      // Every channel, as for a category created in the admin panel (issue #3319): a channel that no
      // category is assigned to shows all of them, so a new one concerns it too.
      expect(compileAsks).toEqual([null]);
      expect(await h.redis.smembers(`${prefix}reconcile-pending-channels:category`)).toEqual([channel.id]);
      expect(await h.redis.sismember(`${prefix}reconcile-pending:category`, '*')).toBe(0);
      const drainJobs = jobs.filter((job) => job.name === 'drain' && job.data.entityType === 'category');
      expect(drainJobs).toHaveLength(1);
      expect(new Set(drainJobs.map((job) => job.options.deduplication?.id))).toEqual(new Set(['reconcile:category']));

      // The queue holds one job for the type, and at most one more behind a running one: run both.
      await reconcile.drain('category');
      await reconcile.drain('category');
      expect(passes).toEqual([channel.id]);
      console.warn(
        `[213 T041c bulk import] rows=${ROWS} asks=${asks.length} drainJobs=${drainJobs.length} passes=${passes.length}`,
      );

      // The pass observed every imported category on the channel, in both languages.
      const known = await sql<Array<{ n: string }>>(
        `select count(*)::text as n from url_redirect_known_addresses where entity_type = 'category' and sales_channel_id = ? and entity_id = any(?::uuid[])`,
        [channel.id, `{${created.map((row) => row.id).join(',')}}`],
      );
      expect(Number(known[0]!.n)).toBe(ROWS * 2);
      expect(await sql(`select 1 from url_redirect_rules where origin = 'automatic' and sales_channel_id = ?`, [channel.id])).toEqual([]);
    } finally {
      scheduler.changed = changed;
      compiler.schedule = schedule;
      (source as { listAddresses: typeof list }).listAddresses = list;
    }
  });
});
