// perf-weight: heavy — a website rule that adds 50 000 products while others are created; a minute or two.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { attachRuleBySql, clearWebsiteRules, websiteRules } from '../../integration/product_visibility_rules/website-rule-fixtures.js';

/**
 * Issue #3268 — how long a write waits while products join a sales channel. A website rule adds
 * `PERF_PRODUCTS` products (default 50 000) to its channel, and bulk edits of 500 products go on and
 * off the default channel, while products are created and URL keys are saved on both channels.
 * Reports the count, the median, the 95th percentile and the longest of each, beside the same with
 * nothing else running. Recorded, not run in CI (`PERF_RUN=true`).
 */
const shouldRun = process.env['PERF_RUN'] === 'true';
const productCount = Number(process.env['PERF_PRODUCTS'] ?? '50000');
const creators = Number(process.env['PERF_CREATORS'] ?? '4');

describe.skipIf(!shouldRun)('waiting for a sales channel’s URL keys (#3268)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let fallback: string;
  let ids: string[];
  let bulk: string[];
  const run = randomUUID().slice(0, 8);
  const sql = <T>(s: string, p: unknown[] = []) => h.em().getConnection().execute<T[]>(s, p);
  const failures: string[] = [];

  async function loop(into: number[], until: () => boolean, body: (n: number) => Promise<{ statusCode: number; body: string }>): Promise<void> {
    for (let n = 0; !until() && failures.length < 20; n += 1) {
      const started = performance.now();
      const res = await body(n);
      into.push(performance.now() - started);
      // A pause between two writes of one person; without it the one process of this test is the queue.
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (res.statusCode >= 400) failures.push(`${res.statusCode} ${res.body.slice(0, 200)}`);
    }
  }
  const summary = (ms: number[]) => {
    const sorted = [...ms].sort((a, b) => a - b);
    const at = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0);
    return { count: ms.length, median: at(0.5), p95: at(0.95), longest: at(1) };
  };
  const admin = (method: 'POST' | 'PUT', url: string, payload: object) => h.app.inject({ method, url: `/api/v1/admin${url}`, ...ADMIN, payload });

  async function traffic(label: string, until: () => boolean, alongside: Promise<unknown>[] = []): Promise<Record<string, ReturnType<typeof summary>>> {
    const create: number[] = [];
    const saveOnRuleChannel: number[] = [];
    const saveOnDefault: number[] = [];
    const save = (into: number[], on: string, product: string) =>
      loop(into, until, (n) => admin('PUT', `/catalog/products/${product}/url-keys`, { channelKeys: [{ channelId: on, key: `${label}-${run}-${on.slice(0, 4)}-${n % 50}` }] }));
    await Promise.all([
      ...Array.from({ length: creators }, (_, c) =>
        loop(create, until, (n) =>
          admin('POST', '/catalog/products', {
            sku: `JLW-${run}-${label}-${c}-${n}`, type: 'simple', name: `Bolt ${run} ${label} ${c} ${n}`, description: '', categoryIds: [], attributeValues: {}, visibility: 'public', status: 'active',
          }),
        ),
      ),
      save(saveOnRuleChannel, channel, ids[0]!),
      save(saveOnDefault, fallback, bulk[0]!),
      ...alongside,
    ]);
    return { create: summary(create), saveOnRuleChannel: summary(saveOnRuleChannel), saveOnDefault: summary(saveOnDefault) };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    // What follows a commit (the index, the shop's pages) holds no lock and is not what is measured.
    (h.eventBus as unknown as { dispatch: () => Promise<void> }).dispatch = async () => undefined;
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    fallback = (await sql<{ id: string }>(`select id from sales_channels where system_default`))[0]!.id;
    ids = (
      await sql<{ id: string }>(
        `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "visibility", "attribute_values", "created_at", "updated_at")
         select gen_random_uuid(), 'JLW-${run}-' || g, 'jlw-${run}-' || g, 'simple', 'active', 'x', 'x', 'public', '{}'::jsonb, now(), now()
           from generate_series(1, ?) g returning id`,
        [productCount + 500],
      )
    ).map((r) => r.id);
    bulk = ids.splice(0, 500);
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) select ?, id from products where sku like 'JLW-${run}-%' and not id = any(?::uuid[])`, [
      await fx.channel(['pl-PL']),
      `{${bulk.join(',')}}`,
    ]);
    await sql('analyze products');
  }, 600_000);

  afterAll(async () => {
    if (!h) return;
    await clearWebsiteRules(h);
    await sql(`delete from products where sku like 'JLW-${run}-%'`);
    await fx.cleanup();
    await teardownBackendServer(h);
  }, 600_000);

  it('the longest wait of a create and of a key save', async () => {
    const quietEnd = performance.now() + 10_000;
    const quiet = await traffic('quiet', () => performance.now() > quietEnd);

    const { ruleId } = await attachRuleBySql(h, [channel]);
    const previewId = randomUUID();
    await sql(
      `insert into website_rule_previews (id, kind, product_rule_id, status, definition, sales_channel_ids, created_by_admin_user_id, created_at, expires_at)
       values (?, 'attach', ?, 'applied', '{}'::jsonb, array[?]::uuid[], ?, now(), now() + interval '1 day')`,
      [previewId, ruleId, channel, randomUUID()],
    );
    await sql(`insert into website_rule_preview_changes (preview_id, sales_channel_id, product_id, op) select ?, ?, t.p, 'join' from unnest(?::uuid[]) as t(p)`, [
      previewId, channel, `{${ids.join(',')}}`,
    ]);

    let done = false;
    const joins: number[] = [];
    const membership = h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
    const started = performance.now();
    let applied = 0;
    let ruleMs = 0;
    const rule = websiteRules(h).applyPreview(previewId).then((r) => {
      applied = r.applied;
      ruleMs = Math.round(performance.now() - started);
    }).finally(() => {
      done = true;
    });
    const edits = loop(joins, () => done, async (n) => {
      if (n > 0) await sql(`delete from sales_channel_products where sales_channel_id = ? and product_id = any(?::uuid[]) and product_id <> ?`, [fallback, `{${bulk.join(',')}}`, bulk[0]!]);
await membership.addManyToChannel(fallback, 'product', bulk);
      return { statusCode: 200, body: '' };
    });
    const busy = await traffic('busy', () => done, [rule, edits]);

    console.info(JSON.stringify({ products: productCount, creators, applied, ruleMs, quiet, busy, bulkEdit: summary(joins), failures: failures.length }, null, 2), failures.slice(0, 5));
    expect(applied).toBeGreaterThanOrEqual(productCount - 1);
    expect(failures).toEqual([]);
    expect(busy['create']!.longest).toBeLessThan(5_000);
  }, 1_800_000);
});
