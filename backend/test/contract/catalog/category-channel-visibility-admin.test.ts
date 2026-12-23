import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { categoryChannelVisibilityResponseSchema, type CategoryChannelVisibilityEntry } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedProductScopesAdmins } from '../../helpers/product-scopes-admins.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';

const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const READER = { cookies: { b2b_session: 'stub-product-scopes-reader-session' } };
const NO_CATALOG = { cookies: { b2b_session: 'stub-product-scopes-no-catalog-session' } };
const URL = '/api/v1/admin/catalog/categories';

/**
 * Issue #2680 — `GET /api/v1/admin/catalog/categories/:id/channel-visibility`: per channel, whether
 * the category is assigned, whether the channel has any category assignment, how many categories
 * are assigned to it, and the ancestors of an assigned category that the channel lacks, root first.
 *
 *   root ── middle ── leaf
 *
 *   `partial` assigns root and leaf (middle missing): leaf is hidden there, middle is named
 *   `none-up` assigns leaf alone: leaf is hidden there, root then middle are named
 *   `full`    assigns all three: leaf is shown there
 *   `open`    assigns nothing: the channel shows every category
 *   `only-gone` assigns `gone` alone, a deleted category: the channel shows every category
 *
 *   `partial` also assigns `gone`, which is not counted (owner ruling on PR #2921)
 */
describe('catalog — a category’s channel visibility on the admin API (#2680) [contract]', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};
  const channels: Record<string, string> = {};

  async function sql(query: string, params: unknown[] = []): Promise<void> {
    await h.em().fork().getConnection().execute(query, params);
  }

  async function insertChannel(label: string): Promise<void> {
    const id = randomUUID();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency,
                                   active, created_at, updated_at)
       values (?, ?, ?::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [id, `c2680v-${run}-${label}`, JSON.stringify({ 'en-US': `2680 ${label}` })],
    );
    channels[label] = id;
  }

  async function insertCategory(name: string, parent: string | null): Promise<void> {
    const id = randomUUID();
    await sql(
      `insert into categories (id, slug, name, sort_order, is_active, parent_category_id, created_at, updated_at)
       values (?, ?, ?::jsonb, 0, true, ?, now(), now())`,
      [id, `c2680v-${run}-${name}`, JSON.stringify({ 'en-US': name }), parent === null ? null : ids[parent]],
    );
    ids[name] = id;
  }

  async function assign(channel: string, ...names: string[]): Promise<void> {
    for (const name of names) {
      await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [
        channels[channel],
        ids[name],
      ]);
    }
  }

  const read = (id: string, who = READER) =>
    h.app.inject({ method: 'GET', url: `${URL}/${id}/channel-visibility`, ...who });

  async function entries(name: string): Promise<Record<string, CategoryChannelVisibilityEntry>> {
    const res = await read(ids[name]!);
    expect(res.statusCode, res.body).toBe(200);
    const body = categoryChannelVisibilityResponseSchema.parse(res.json());
    expect(body.data.categoryId).toBe(ids[name]);
    const byId = new Map(body.data.channels.map((entry) => [entry.channelId, entry]));
    return Object.fromEntries(Object.entries(channels).map(([label, id]) => [label, byId.get(id)!]));
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedProductScopesAdmins(h);
    await insertCategory('root', null);
    await insertCategory('middle', 'root');
    await insertCategory('leaf', 'middle');
    await insertCategory('gone', null);
    await sql(`update categories set deleted_at = now() where id = ?`, [ids['gone']]);
    for (const label of ['partial', 'none-up', 'full', 'open', 'only-gone']) await insertChannel(label);
    await assign('partial', 'root', 'leaf', 'gone');
    await assign('only-gone', 'gone');
    await assign('none-up', 'leaf');
    await assign('full', 'root', 'middle', 'leaf');
  });

  afterAll(async () => {
    if (!h) return;
    const connection = h.em().fork().getConnection();
    await connection.execute(`delete from sales_channel_categories where sales_channel_id = any(?::uuid[])`, [
      `{${Object.values(channels).join(',')}}`,
    ]);
    for (const name of ['leaf', 'middle', 'root', 'gone']) await connection.execute(`delete from categories where id = ?`, [ids[name]]);
    for (const id of Object.values(channels)) await connection.execute(`delete from sales_channels where id = ?`, [id]);
    await teardownBackendServer(h);
  });

  it('names, per channel the category is assigned to, the ancestors that channel lacks, root first', async () => {
    const leaf = await entries('leaf');
    expect(leaf['partial']).toMatchObject({ assigned: true, channelHasCategoryAssignments: true });
    expect(leaf['partial']!.unassignedAncestors).toEqual([{ id: ids['middle'], name: { 'en-US': 'middle' } }]);
    expect(leaf['none-up']!.unassignedAncestors.map((a) => a.id)).toEqual([ids['root'], ids['middle']]);
    expect(leaf['full']).toMatchObject({ assigned: true, channelHasCategoryAssignments: true, unassignedAncestors: [] });
  });

  it('counts, per channel, the categories assigned to it — assigned or not, the category asked about', async () => {
    const leaf = await entries('leaf');
    expect(leaf['partial']!.assignedCategoryCount).toBe(2);
    expect(leaf['none-up']!.assignedCategoryCount).toBe(1);
    expect(leaf['full']!.assignedCategoryCount).toBe(3);
    expect(leaf['open']!.assignedCategoryCount).toBe(0);
    const middle = await entries('middle');
    expect(middle['partial']).toMatchObject({ assigned: false, assignedCategoryCount: 2 });
    expect(middle['none-up']).toMatchObject({ assigned: false, assignedCategoryCount: 1 });
  });

  it('counts no assignment of a deleted category: a channel whose only one is deleted has none', async () => {
    const leaf = await entries('leaf');
    expect(leaf['partial']).toMatchObject({ channelHasCategoryAssignments: true, assignedCategoryCount: 2 });
    expect(leaf['only-gone']).toMatchObject({
      assigned: false,
      channelHasCategoryAssignments: false,
      assignedCategoryCount: 0,
      unassignedAncestors: [],
    });
    const root = await entries('root');
    expect(root['only-gone']).toMatchObject({ channelHasCategoryAssignments: false, assignedCategoryCount: 0 });
  });

  it('answers every channel: one the category is not on, with whether that channel has any category assignment', async () => {
    const leaf = await entries('leaf');
    expect(leaf['open']).toMatchObject({
      code: `c2680v-${run}-open`,
      assigned: false,
      channelHasCategoryAssignments: false,
      unassignedAncestors: [],
    });
    const middle = await entries('middle');
    expect(middle['partial']).toMatchObject({ assigned: false, channelHasCategoryAssignments: true, unassignedAncestors: [] });
    expect(middle['full']).toMatchObject({ assigned: true, unassignedAncestors: [] });
  });

  it('a root has no ancestors to lack', async () => {
    const root = await entries('root');
    expect(root['partial']).toMatchObject({ assigned: true, unassignedAncestors: [] });
    expect(root['none-up']).toMatchObject({ assigned: false, channelHasCategoryAssignments: true });
  });

  it('is 404 for a category that does not exist, and needs catalog:read', async () => {
    const missing = await read(randomUUID(), ADMIN);
    expect(missing.statusCode, missing.body).toBe(404);
    const forbidden = await read(ids['leaf']!, NO_CATALOG);
    expect(forbidden.statusCode, forbidden.body).toBe(403);
  });

  /**
   * Issue #2680 part 3b — the route's off state. It is registered only when `catalog` is composed
   * with the sales-channel membership port, and that port is `sales_channels`'. That module has no
   * off state on either axis (`module-activation.md`): it declares `activation.nonDeactivatable`,
   * so the operator flip is refused and the module is required to be present, and `catalog`
   * declares it in `dependencies`, so a platform without it does not compose `catalog` at all.
   * The route therefore has no "sales channels off" form to answer in; what is pinned is that the
   * flip is refused with the module's own reason and the route keeps answering after it.
   */
  it('has no sales-channels-off form: the flip is refused and the route keeps answering', async () => {
    const salesChannels = REGISTERED_MANIFESTS.find((entry) => entry.manifest.id === 'sales_channels')?.manifest;
    const reason = (salesChannels?.activation as { reason?: string } | undefined)?.reason;
    expect(reason, 'sales_channels declares no non-deactivatable reason').toBeTruthy();
    const catalog = REGISTERED_MANIFESTS.find((entry) => entry.manifest.id === 'catalog')?.manifest;
    expect(catalog?.dependencies ?? []).toContain('sales_channels');

    const flip = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/modules/sales_channels/activation',
      payload: { active: false },
      ...ADMIN,
    });
    expect(flip.statusCode, flip.body).toBe(409);
    expect(flip.json().error.code).toBe('MODULE_NOT_DEACTIVATABLE');
    expect(flip.json().error.message).toBe(reason);

    const after = await read(ids['leaf']!);
    expect(after.statusCode, after.body).toBe(200);
  });
});
