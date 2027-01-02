import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, PRODUCT_VISIBILITY_ERROR_CODES as E } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupPricingFixture } from '../../helpers/pricing-fixture.js';
import { ADMIN, call, clearConfiguration, clearFlags, flagsOf, forgetTestRoles, roleWith, settleFlags, type TestRole } from './fixtures.js';
import {
  admissions,
  bridgeProduct,
  channelMembers,
  clearWebsiteRules,
  createChannel,
  createProduct,
  isMember,
  membershipAudit,
  membershipPort,
  previewChanges,
  recordMembershipEvents,
  websiteRules,
  websiteRulesFenced,
} from './website-rule-fixtures.js';
import type { SearchCradle } from '../../../../packages/modules/search/src/backend/index.js';
import { createPresenceEpochs } from '../../../../packages/modules/product_visibility_rules/src/backend/workers/website-rule-worker.js';

/**
 * Spec 202 T056 [real DB] — the website rule: named rules (FR-050, FR-056), attach and change only
 * through a preview whose snapshot the apply job writes exactly (FR-053, SC-004), one rule per
 * channel (FR-051, US4-7), detach (FR-058), no rule ⇒ nothing moves (US4-1, FR-052), attribution
 * (FR-072), live products only (FR-079), and the preview's abuse bounds (TM-11).
 *
 * The rule here tests the seeded `color` attribute, so the seeded products take part too: the
 * assertions read the snapshot rows rather than assume a product count.
 */
const BLUE = { match: 'all', conditions: [{ kind: 'attribute_choice', attributeKey: 'color', optionKeys: ['blue'] }] };
const RED = { match: 'all', conditions: [{ kind: 'attribute_choice', attributeKey: 'color', optionKeys: ['red'] }] };

describe('website rule (spec 202, T056)', () => {
  let h: BackendServerHandle;
  let manager: TestRole;
  let stamp = 0;

  const name = (label: string) => `${label} ${Date.now()}-${(stamp += 1)}`;

  async function createRule(definition: unknown = BLUE, label = 'Blue products'): Promise<{ id: string; name: string }> {
    const res = await call(h, 'POST', '/product-rules', { payload: { name: name(label), definition } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body.data.id, name: res.body.data.name };
  }

  async function preview(body: unknown, cookies: Record<string, string> = ADMIN): Promise<string> {
    const res = await call(h, 'POST', '/website-rules/previews', { payload: body, cookies });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    return res.body.data.previewId as string;
  }

  async function readyPreview(body: unknown): Promise<string> {
    const id = await preview(body);
    await websiteRules(h).runPreview(id);
    return id;
  }

  async function confirm(previewId: string, cookies: Record<string, string> = ADMIN) {
    return call(h, 'POST', `/website-rules/previews/${previewId}/confirm`, { cookies });
  }

  async function confirmAndApply(previewId: string): Promise<void> {
    const res = await confirm(previewId);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await websiteRules(h).applyPreview(previewId);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    // Production marks a product for the search index and a queue writes it later. The test server has
    // no queue: each membership event would rewrite the product in the index of every channel, ever
    // slower as the cases add channels. Nothing here reads the index, so a mark only returns.
    vi.spyOn(h.container.cradle['searchIndexSync'] as SearchCradle['searchIndexSync'], 'mark').mockResolvedValue(undefined);
    await clearWebsiteRules(h);
    manager = await roleWith(h, ['product_visibility:read', 'product_visibility:manage'], 'pvr_mgr');
  }, 5 * 60_000);

  beforeEach(async () => {
    // The administrators this file previews as would otherwise leave previews standing across
    // cases and meet the per-administrator cap, which is asserted on its own. Only their
    // previews are removed (changes cascade); other files' previews are not this file's to wipe.
    await h.orm.em
      .fork()
      .getConnection()
      .execute(`delete from "website_rule_previews" where "created_by_admin_user_id" in (?, ?)`, [
        TEST_ADMIN_ID,
        manager.adminUserId,
      ]);
  });

  afterAll(async () => {
    await clearWebsiteRules(h);
    forgetTestRoles();
    await teardownBackendServer(h);
  });

  describe('product rules (FR-050, FR-056)', () => {
    it('saves a named rule and lists the attributes a rule may name', async () => {
      const rule = await createRule();
      const attributes = await call(h, 'GET', '/attributes');
      expect(attributes.status).toBe(200);
      type Option = { key: string; labelDefault: string; label: Record<string, string> };
      const color = (attributes.body.data.items as Array<{ key: string; kind: string; options: Option[] }>).find((a) => a.key === 'color');
      expect(color).toMatchObject({ kind: 'choice' });
      expect(color!.options.map((o) => o.key)).toEqual(expect.arrayContaining(['red', 'green', 'blue']));
      // T103 — each option carries its labels, so the editor shows a label and sends the key.
      for (const option of color!.options) {
        expect(typeof option.labelDefault).toBe('string');
        expect(option.label).toEqual(expect.any(Object));
      }
      expect((attributes.body.data.items as Array<{ key: string }>).some((a) => a.key === 'internal_sku_notes')).toBe(false);
      const overview = await call(h, 'GET', '/overview');
      expect(overview.body.data.productRules).toEqual(expect.arrayContaining([expect.objectContaining({ id: rule.id, version: 1 })]));
    });

    it('refuses an attribute that is not a global boolean / choice attribute, or an unknown option', async () => {
      const res = await call(h, 'POST', '/product-rules', {
        payload: {
          name: name('Bad'),
          definition: {
            match: 'any',
            conditions: [
              { kind: 'attribute_choice', attributeKey: 'internal_sku_notes', optionKeys: ['x'] },
              { kind: 'attribute_choice', attributeKey: 'color', optionKeys: ['purple'] },
            ],
          },
        },
      });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(res.body.error.details).toEqual([
        { path: 'definition.conditions.0.attributeKey', issue: 'unknown_attribute' },
        { path: 'definition.conditions.1.optionKeys', issue: 'unknown_option' },
      ]);
    });

    it('T103: reads a saved rule — definition, version and the channels it governs — with the read permission', async () => {
      const channel = await createChannel(h, 'wr-read');
      const rule = await createRule();
      const reader = await roleWith(h, ['product_visibility:read'], 'pvr_read');
      const unattached = await call(h, 'GET', `/product-rules/${rule.id}`, { cookies: reader.cookies });
      expect(unattached.status, JSON.stringify(unattached.body)).toBe(200);
      expect(unattached.headers['etag']).toBe('"1"');
      expect(unattached.body.data).toEqual({ id: rule.id, name: rule.name, version: 1, definition: BLUE, attachments: [] });

      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
      const attached = await call(h, 'GET', `/product-rules/${rule.id}`);
      expect(attached.status).toBe(200);
      expect(attached.body.data.attachments).toEqual([{ salesChannelId: channel, attachedAt: expect.any(String) }]);

      for (const id of [randomUUID(), 'not-a-uuid']) {
        const missing = await call(h, 'GET', `/product-rules/${id}`);
        expect(missing.status).toBe(404);
        expect(missing.body.error.code).toBe(ERROR_CODES.NOT_FOUND);
        expect(missing.body.error.details ?? []).toEqual([]);
      }
      const nobody = await roleWith(h, [], 'pvr_none');
      expect((await call(h, 'GET', `/product-rules/${rule.id}`, { cookies: nobody.cookies })).status).toBe(403);
    });

    it('T103: an unattached rule’s definition saves directly against the version read; a stale version is refused', async () => {
      const rule = await createRule();
      const saved = await call(h, 'PATCH', `/product-rules/${rule.id}`, { payload: { definition: RED }, ifMatch: '"1"' });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.data).toMatchObject({ version: 2, definition: RED });
      const stale = await call(h, 'PATCH', `/product-rules/${rule.id}`, { payload: { definition: BLUE }, ifMatch: '"1"' });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe(ERROR_CODES.VERSION_CONFLICT);
      expect((await call(h, 'GET', `/product-rules/${rule.id}`)).body.data.definition).toEqual(RED);
    });

    it('refuses a duplicate name', async () => {
      const rule = await createRule();
      const res = await call(h, 'POST', '/product-rules', { payload: { name: rule.name, definition: BLUE } });
      expect(res.status).toBe(422);
    });

    it('TM-11: bounds the definition and the preview body (Zod)', async () => {
      const tooMany = { match: 'any', conditions: Array.from({ length: 21 }, () => BLUE.conditions[0]) };
      expect((await call(h, 'POST', '/product-rules', { payload: { name: name('Big'), definition: tooMany } })).status).toBe(400);
      const manyOptions = { match: 'all', conditions: [{ kind: 'attribute_choice', attributeKey: 'color', optionKeys: Array.from({ length: 101 }, (_, i) => `o${i}`) }] };
      expect((await call(h, 'POST', '/product-rules', { payload: { name: name('Opts'), definition: manyOptions } })).status).toBe(400);
      expect((await call(h, 'POST', '/product-rules', { payload: { name: 'x'.repeat(121), definition: BLUE } })).status).toBe(400);
      const longKey = { match: 'all', conditions: [{ kind: 'attribute_boolean', attributeKey: 'k'.repeat(101), value: true }] };
      expect((await call(h, 'POST', '/product-rules', { payload: { name: name('Key'), definition: longKey } })).status).toBe(400);
      const rule = await createRule();
      const ids = Array.from({ length: 51 }, () => '00000000-0000-4000-8000-000000000001');
      const res = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'attach', productRuleId: rule.id, salesChannelIds: ids } });
      expect(res.status).toBe(400);
    });
  });

  describe('attach through a preview (FR-053, SC-004, FR-079)', () => {
    it('leaves off a product whose URL key is another product\'s there, adds the others, and adds it once the key is free (issue #3268)', async () => {
      const channel = await createChannel(h, 'wr-key-taken');
      const [holder, joiner, other] = [await createProduct(h, { color: 'blue' }), await createProduct(h, { color: 'blue' }), await createProduct(h, { color: 'blue' })];
      const connection = h.orm.em.fork().getConnection();
      const [{ slug }] = await connection.execute<[{ slug: string }]>(`select "slug" from "products" where "id" = ?`, [joiner]);
      await bridgeProduct(h, channel, holder);
      await connection.execute(`insert into "product_url_keys" ("id", "product_id", "sales_channel_id", "language_code", "key", "created_at", "updated_at") values (gen_random_uuid(), ?, ?, null, ?, now(), now())`, [
        holder,
        channel,
        slug,
      ]);
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
      const members = await channelMembers(h, channel);
      expect(members).toEqual(expect.arrayContaining([holder, other]));
      expect(members).not.toContain(joiner);

      await connection.execute(`delete from "product_url_keys" where "product_id" = ? and "sales_channel_id" = ?`, [holder, channel]);
      await websiteRules(h).reconcileAll();
      expect(await channelMembers(h, channel)).toContain(joiner);
    });

    describe('the products it left off (issue #3495)', () => {
      /** A channel where `holder` has the Global key of `joiner` as its own key, both meeting the rule. */
      async function takenKey(prefix: string): Promise<{ channel: string; holder: string; joiner: string; key: string }> {
        const channel = await createChannel(h, prefix);
        const holder = await createProduct(h, { color: 'blue' });
        const joiner = await createProduct(h, { color: 'blue' });
        const connection = h.orm.em.fork().getConnection();
        const [{ slug: key }] = await connection.execute<[{ slug: string }]>(`select "slug" from "products" where "id" = ?`, [joiner]);
        await bridgeProduct(h, channel, holder);
        await connection.execute(
          `insert into "product_url_keys" ("id", "product_id", "sales_channel_id", "language_code", "key", "created_at", "updated_at") values (gen_random_uuid(), ?, ?, null, ?, now(), now())`,
          [holder, channel, key],
        );
        return { channel, holder, joiner, key };
      }

      async function follow(channel: string, definition: unknown = BLUE): Promise<string> {
        const rule = await createRule(definition);
        await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
        return rule.id;
      }

      const leftOff = (channel: string, query = '', cookies: Record<string, string> = ADMIN) =>
        call(h, 'GET', `/website-rules/attachments/${channel}/left-off${query}`, { cookies });

      /** The count the page shows; `null` while it says "not checked yet". */
      async function countOf(channel: string): Promise<number | null | undefined> {
        const attachments = (await call(h, 'GET', '/overview')).body.data.websiteRuleAttachments as Array<{ salesChannelId: string; leftOff: { count: number } | null }>;
        const found = attachments.find((a) => a.salesChannelId === channel);
        return found?.leftOff === null ? null : found?.leftOff.count;
      }

      // No worker runs here, so the evaluation after a presence change is recorded by hand.
      beforeAll(async () => {
        const epochs = createPresenceEpochs(h.redis);
        await epochs.markReconciled(await epochs.presenceEpoch());
      });

      it('counts them and names the key and the other product, until the key is free', async () => {
        const { channel, holder, joiner, key } = await takenKey('wr-left-off');
        await follow(channel);
        expect(await countOf(channel)).toBe(1);
        const listed = await leftOff(channel);
        expect(listed.status, JSON.stringify(listed.body)).toBe(200);
        expect(listed.body.data).toMatchObject({ hidden: 0, checkedAt: expect.any(String), page: 1, pageSize: 20, total: 1 });
        expect(listed.body.data.items).toEqual([
          expect.objectContaining({
            productId: joiner,
            name: expect.any(String),
            sku: expect.any(String),
            conflicts: [{ key, languageCode: null, former: false, heldBy: { productId: holder, name: expect.any(String), languageCode: null } }],
          }),
        ]);
        expect((await leftOff(channel, '?page=2')).body.data).toMatchObject({ items: [], total: 1 });

        await h.orm.em.fork().getConnection().execute(`delete from "product_url_keys" where "product_id" = ?`, [holder]);
        await websiteRules(h).reconcileAll();
        expect(await isMember(h, channel, joiner)).toBe(true);
        expect(await countOf(channel)).toBe(0);
        expect((await leftOff(channel)).body.data).toMatchObject({ items: [], hidden: 0, total: 0 });
      });

      it('counts a product the administrator may not see, and does not name it', async () => {
        const { channel } = await takenKey('wr-left-off-hidden');
        await follow(channel);
        const noCatalogue = await roleWith(h, ['product_visibility:read'], 'pvr_lo');
        const seesNone = await roleWith(h, ['product_visibility:read', 'catalog:read', 'rfqs:handle'], 'pvr_lo');
        for (const role of [noCatalogue, seesNone]) {
          const listed = await leftOff(channel, '', role.cookies);
          expect(listed.status, JSON.stringify(listed.body)).toBe(200);
          expect(listed.body.data).toEqual({ items: [], hidden: 1, checkedAt: expect.any(String), page: 1, pageSize: 20, total: 1 });
        }
        expect((await leftOff(channel, '', (await roleWith(h, ['catalog:read'], 'pvr_lo')).cookies)).status).toBe(403);
      });

      it('names a product the administrator may see, and not the hidden one that has its key', async () => {
        const { channel, holder, joiner, key } = await takenKey('wr-left-off-holder');
        const pricing = await setupPricingFixture(h);
        await clearConfiguration(h);
        await clearFlags(h);
        try {
          // The role sees products with a PLN price: the one left off has one, the other has none.
          await pricing.setBase({ id: joiner }, { product: [{ minQuantity: 1, maxQuantity: null, amount: '10' }], variants: {} });
          const category = await call(h, 'POST', '/categories', { payload: { name: name('PLN>0'), conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero' }] } });
          const role = await roleWith(h, ['product_visibility:read', 'catalog:read', 'rfqs:handle'], 'pvr_lo');
          const target = { kind: 'category', categoryId: category.body.data.id as string };
          expect((await call(h, 'PUT', `/role-mappings/${role.roleId}`, { payload: { target } })).status).toBe(200);
          await flagsOf(h).requestRebuild(['PLN']);
          await settleFlags(h);
          await follow(channel);

          const holderName = (await leftOff(channel)).body.data.items[0].conflicts[0].heldBy.name as string;
          const listed = await leftOff(channel, '', role.cookies);
          expect(listed.body.data).toMatchObject({ hidden: 0, total: 1 });
          expect(listed.body.data.items).toEqual([expect.objectContaining({ productId: joiner, conflicts: [{ key, languageCode: null, former: false }] })]);
          for (const mark of [holder, holderName]) expect(JSON.stringify(listed.body)).not.toContain(mark);
        } finally {
          await clearConfiguration(h);
          await clearFlags(h);
          await pricing.clearBooks();
          await pricing.resetBase();
        }
      });

      it('a check that began before the rule changed lists nothing under the new rule', async () => {
        const { channel, joiner } = await takenKey('wr-left-off-race');
        const ruleId = await follow(channel);
        const change = await readyPreview({ kind: 'change', productRuleId: ruleId, definition: RED });
        const listed = () =>
          h.orm.em.fork().getConnection().execute(`select "product_id" from "website_rule_left_offs" where "sales_channel_id" = ?`, [channel]);
        expect(await listed()).toEqual([{ product_id: joiner }]);

        // The rule changes after the check read it, and before its first batch writes.
        let changed = false;
        await websiteRulesFenced(h).reconcileAll({
          assertCurrent: async () => {
            if (changed) return;
            changed = true;
            expect((await confirm(change)).status).toBe(202);
            expect(await listed()).toEqual([]);
          },
        });
        expect(changed).toBe(true);
        expect(await listed()).toEqual([]);
        expect(await countOf(channel)).toBe(0);
      });

      it('no longer lists a product that stopped meeting the rule, by its evaluation or by a change of the rule', async () => {
        const first = await takenKey('wr-left-off-out');
        await follow(first.channel);
        await h.orm.em.fork().getConnection().execute(`update "products" set "status" = 'inactive' where "id" = ?`, [first.joiner]);
        await websiteRules(h).markProducts([first.joiner]);
        await websiteRules(h).evaluateMarked();
        expect(await countOf(first.channel)).toBe(0);

        const second = await takenKey('wr-left-off-change');
        const ruleId = await follow(second.channel);
        expect(await countOf(second.channel)).toBe(1);
        const change = await readyPreview({ kind: 'change', productRuleId: ruleId, definition: RED });
        expect((await confirm(change)).status).toBe(202);
        expect(await countOf(second.channel)).toBeNull();
        await websiteRules(h).applyPreview(change);
        expect(await countOf(second.channel)).toBe(0);
      });

      it('says "not checked yet" after an upgrade and after the module was off, until every product was checked', async () => {
        const { channel } = await takenKey('wr-left-off-unknown');
        await follow(channel);
        await h.orm.em.fork().getConnection().execute(`update "website_rule_attachments" set "left_offs_checked_at" = null where "sales_channel_id" = ?`, [channel]);
        expect(await countOf(channel)).toBeNull();
        expect((await leftOff(channel)).body.data).toEqual({ items: [], hidden: 0, checkedAt: null, page: 1, pageSize: 20, total: 0 });
        await websiteRules(h).reconcileAll();
        expect(await countOf(channel)).toBe(1);

        const epochs = createPresenceEpochs(h.redis);
        await epochs.bumpPresenceEpoch();
        expect(await countOf(channel)).toBeNull();
        expect((await leftOff(channel)).body.data).toMatchObject({ items: [], checkedAt: null });
        await epochs.markReconciled(await epochs.presenceEpoch());
        expect(await countOf(channel)).toBe(1);
      });

      it('forgets them when the rule is detached, and answers 404 for a channel without a rule', async () => {
        const { channel } = await takenKey('wr-left-off-detach');
        await follow(channel);
        expect((await call(h, 'DELETE', `/website-rules/attachments/${channel}`)).status).toBe(204);
        const rows = await h.orm.em.fork().getConnection().execute(`select 1 from "website_rule_left_offs" where "sales_channel_id" = ?`, [channel]);
        expect(rows).toEqual([]);
        for (const id of [channel, 'not-a-channel']) expect((await leftOff(id)).status).toBe(404);
      });
    });

    it('counts per channel, then applies exactly the snapshot', async () => {
      const channel = await createChannel(h, 'wr-attach');
      const stays = await createProduct(h, { color: 'blue' });
      const leaves = await createProduct(h, { color: 'green' });
      const joins = await createProduct(h, { color: 'blue' });
      const inactive = await createProduct(h, { color: 'blue' }, { status: 'inactive' });
      const archived = await createProduct(h, { color: 'blue' }, { archived: true });
      const deleted = await createProduct(h, { color: 'blue' }, { deleted: true });
      const joinsThenDeactivated = await createProduct(h, { color: 'blue' });
      for (const p of [stays, leaves]) await bridgeProduct(h, channel, p);
      const rule = await createRule();

      const previewId = await preview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      expect((await call(h, 'GET', `/website-rules/previews/${previewId}`)).body.data.status).toBe('pending');
      await websiteRules(h).runPreview(previewId);
      const ready = await call(h, 'GET', `/website-rules/previews/${previewId}`);
      expect(ready.body.data.status).toBe('ready');

      const snapshot = await previewChanges(h, previewId);
      expect(snapshot).toContain(`${channel}:${joins}:join`);
      expect(snapshot).toContain(`${channel}:${leaves}:leave`);
      for (const p of [stays, inactive, archived, deleted]) expect(snapshot.some((s) => s.includes(p))).toBe(false);
      const joinCount = snapshot.filter((s) => s.endsWith(':join')).length;
      const leaveCount = snapshot.filter((s) => s.endsWith(':leave')).length;
      expect(ready.body.data.counts).toEqual({ [channel]: { join: joinCount, leave: leaveCount } });

      // Changes after the preview are not applied by the confirm (SC-004): a product that
      // starts to meet the rule is left for the steady state; one deactivated is never added (FR-079).
      const lateJoiner = await createProduct(h, { color: 'blue' });
      await h.orm.em.fork().getConnection().execute(`update "products" set "status" = 'inactive' where "id" = ?`, [joinsThenDeactivated]);

      const recorder = recordMembershipEvents(h);
      try {
        await confirmAndApply(previewId);
      } finally {
        recorder.stop();
      }
      const members = await channelMembers(h, channel);
      expect(members).toContain(stays);
      expect(members).toContain(joins);
      expect(members).not.toContain(leaves);
      expect(members).not.toContain(lateJoiner);
      expect(members).not.toContain(joinsThenDeactivated);
      for (const p of [inactive, archived, deleted]) expect(members).not.toContain(p);
      // One event per product that joined or left (LOW 12).
      const mine = recorder.events.filter((e) => e.channelId === channel);
      expect(mine.length).toBe(joinCount - 1 + leaveCount);
      expect(new Set(mine.map((e) => e.entityId)).size).toBe(mine.length);
      // FR-072: the membership audit row names the rule.
      const [audit] = await membershipAudit(h, channel, joins);
      expect(audit!.stateAfter).toMatchObject({ source: `website_rule:${rule.id}` });
      // The admissions ledger has a row per token add (N2).
      expect(await admissions(h, channel)).toContain(joins);
      expect(await admissions(h, channel)).not.toContain(stays);
      // The snapshot is consumed.
      expect(await previewChanges(h, previewId)).toEqual([]);
      expect((await call(h, 'GET', `/website-rules/previews/${previewId}`)).body.data.status).toBe('applied');
    });

    it('refuses a stale preview: expired, or the rule moved since', async () => {
      const channel = await createChannel(h, 'wr-stale');
      const rule = await createRule();
      const expired = await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      await h.orm.em.fork().getConnection().execute(`update "website_rule_previews" set "expires_at" = now() - interval '1 minute' where "id" = ?`, [expired]);
      const res1 = await confirm(expired);
      expect(res1.status).toBe(409);
      expect(res1.body.error.code).toBe(E.WEBSITE_RULE_PREVIEW_STALE);

      const moved = await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      const patched = await call(h, 'PATCH', `/product-rules/${rule.id}`, { payload: { definition: RED } });
      expect(patched.status).toBe(200);
      expect(patched.body.data.version).toBe(2);
      const res2 = await confirm(moved);
      expect(res2.status).toBe(409);
      expect(res2.body.error.code).toBe(E.WEBSITE_RULE_PREVIEW_STALE);
      expect(await isMember(h, channel, '00000000-0000-4000-8000-000000000102')).toBe(false);
    });

    it('a preview not yet ready cannot be confirmed', async () => {
      const channel = await createChannel(h, 'wr-pending');
      const rule = await createRule();
      const pending = await preview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      const res = await confirm(pending);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(E.WEBSITE_RULE_PREVIEW_STALE);
    });

    it('one rule per channel; one rule may govern two channels (FR-051, US4-7)', async () => {
      const a = await createChannel(h, 'wr-a');
      const b = await createChannel(h, 'wr-b');
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [a, b] }));
      const overview = await call(h, 'GET', '/overview');
      const attached = (overview.body.data.websiteRuleAttachments as Array<{ salesChannelId: string; productRuleId: string }>).filter((x) => x.productRuleId === rule.id);
      expect(attached.map((x) => x.salesChannelId).sort()).toEqual([a, b].sort());

      const other = await createRule(RED, 'Red products');
      const second = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'attach', productRuleId: other.id, salesChannelIds: [a] } });
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe(E.CHANNEL_ALREADY_GOVERNED);
    });

    it('a channel taken by another rule between preview and confirm is refused at confirm', async () => {
      const channel = await createChannel(h, 'wr-race');
      const first = await createRule();
      const second = await createRule(RED, 'Red products');
      const p1 = await readyPreview({ kind: 'attach', productRuleId: first.id, salesChannelIds: [channel] });
      const p2 = await readyPreview({ kind: 'attach', productRuleId: second.id, salesChannelIds: [channel] });
      await confirmAndApply(p1);
      const res = await confirm(p2);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(E.CHANNEL_ALREADY_GOVERNED);
    });

    it('ignores a channel deleted before the preview ran or before the confirm', async () => {
      const kept = await createChannel(h, 'wr-kept');
      const gone = await createChannel(h, 'wr-gone');
      const rule = await createRule();
      const id = await preview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [kept, gone] });
      const code = (await h.orm.em.fork().getConnection().execute<Array<{ code: string }>>(`select "code" from "sales_channels" where "id" = ?`, [gone]))[0]!.code;
      const del = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/sales-channels/${code}`, cookies: ADMIN });
      expect(del.statusCode, del.body).toBe(204);
      await websiteRules(h).runPreview(id);
      const ready = await call(h, 'GET', `/website-rules/previews/${id}`);
      expect(Object.keys(ready.body.data.counts)).toEqual([kept]);
      await confirmAndApply(id);
      const overview = await call(h, 'GET', '/overview');
      const attached = (overview.body.data.websiteRuleAttachments as Array<{ salesChannelId: string; productRuleId: string }>).filter((x) => x.productRuleId === rule.id);
      expect(attached.map((x) => x.salesChannelId)).toEqual([kept]);
    });

    it('ignores a governed channel deleted after the attach: change, reconcile and delete of the rule still work', async () => {
      const kept = await createChannel(h, 'wr-kept2');
      const gone = await createChannel(h, 'wr-gone2');
      const blue = await createProduct(h, { color: 'blue' });
      const red = await createProduct(h, { color: 'red' });
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [kept, gone] }));
      const code = (await h.orm.em.fork().getConnection().execute<Array<{ code: string }>>(`select "code" from "sales_channels" where "id" = ?`, [gone]))[0]!.code;
      const del = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/sales-channels/${code}?fallbackToDefault=true`, cookies: ADMIN });
      expect(del.statusCode, del.body).toBe(204);

      const change = await readyPreview({ kind: 'change', productRuleId: rule.id, definition: RED });
      expect(Object.keys((await call(h, 'GET', `/website-rules/previews/${change}`)).body.data.counts)).toEqual([kept]);
      await confirmAndApply(change);
      expect(await isMember(h, kept, red)).toBe(true);
      expect(await isMember(h, kept, blue)).toBe(false);
      await websiteRules(h).reconcileAll();

      expect((await call(h, 'DELETE', `/website-rules/attachments/${kept}`)).status).toBe(204);
      const removed = await call(h, 'DELETE', `/product-rules/${rule.id}`);
      expect(removed.status, JSON.stringify(removed.body)).toBe(204);
    });

    it('writes each sales channel in a transaction of its own (#3268)', async () => {
      const channels = [await createChannel(h, 'wr-tx-a'), await createChannel(h, 'wr-tx-b')];
      await createProduct(h, { color: 'blue' });
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: channels }));
      const written = await h.orm.em
        .fork()
        .getConnection()
        .execute<Array<{ tx: string; n: number }>>(
          `select xmin::text as tx, count(distinct sales_channel_id)::int as n from sales_channel_products where sales_channel_id in (?, ?) group by xmin::text`,
          channels,
        );
      expect(written.length).toBeGreaterThanOrEqual(2);
      expect(written.every(({ n }) => n === 1)).toBe(true);
    });

    it('a failed apply batch leaves nothing behind and keeps its snapshot; a retry completes it', async () => {
      const channel = await createChannel(h, 'wr-rollback');
      const first = await createProduct(h, { color: 'blue' });
      const second = await createProduct(h, { color: 'blue' });
      const rule = await createRule();
      const id = await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      const snapshot = await previewChanges(h, id);
      expect(snapshot).toEqual(expect.arrayContaining([`${channel}:${first}:join`, `${channel}:${second}:join`]));
      expect((await confirm(id)).status).toBe(202);

      // The batch's set-based write (R-11) lands its bridge rows, audit rows and events on the
      // transaction, then fails: all of it must go.
      const port = membershipPort(h);
      const original = port.addManyToChannel.bind(port);
      const spy = vi.spyOn(port, 'addManyToChannel').mockImplementation(async (...args) => {
        const result = await original(...args);
        expect(result.changedIds).toEqual(expect.arrayContaining([first, second]));
        throw new Error('bridge write failed');
      });
      const recorder = recordMembershipEvents(h);
      try {
        await expect(websiteRules(h).applyPreview(id)).rejects.toThrow('bridge write failed');
      } finally {
        spy.mockRestore();
        recorder.stop();
      }
      expect(await channelMembers(h, channel)).toEqual([]);
      expect(await admissions(h, channel)).toEqual([]);
      for (const p of [first, second]) expect(await membershipAudit(h, channel, p)).toEqual([]);
      expect(recorder.events.filter((e) => e.channelId === channel)).toEqual([]);
      expect(await previewChanges(h, id)).toEqual(snapshot);

      await websiteRules(h).applyPreview(id);
      expect(await channelMembers(h, channel)).toEqual(expect.arrayContaining([first, second]));
      expect(await previewChanges(h, id)).toEqual([]);
    });
  });

  describe('change and detach', () => {
    it('a definition change of an attached rule needs a preview, then applies its snapshot (FR-053)', async () => {
      const channel = await createChannel(h, 'wr-change');
      const red = await createProduct(h, { color: 'red' });
      const blue = await createProduct(h, { color: 'blue' });
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
      expect(await isMember(h, channel, blue)).toBe(true);

      const direct = await call(h, 'PATCH', `/product-rules/${rule.id}`, { payload: { definition: RED } });
      expect(direct.status).toBe(409);
      expect(direct.body.error.code).toBe(E.WEBSITE_RULE_PREVIEW_REQUIRED);
      const renamed = await call(h, 'PATCH', `/product-rules/${rule.id}`, { payload: { name: name('Renamed') } });
      expect(renamed.status).toBe(200);
      expect(renamed.body.data.version).toBe(1);

      const change = await readyPreview({ kind: 'change', productRuleId: rule.id, definition: RED });
      await confirmAndApply(change);
      expect(await isMember(h, channel, red)).toBe(true);
      expect(await isMember(h, channel, blue)).toBe(false);
      expect(await admissions(h, channel)).not.toContain(blue);
      const overview = await call(h, 'GET', '/overview');
      expect(overview.body.data.productRules.find((r: { id: string }) => r.id === rule.id).version).toBe(2);
    });

    it('T103: a change preview taken against a version that moved is refused, so a stale edit cannot overwrite a newer one', async () => {
      const channel = await createChannel(h, 'wr-change-stale');
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
      // Another administrator's change lands first: version 1 → 2.
      const first = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'change', productRuleId: rule.id, definition: RED }, ifMatch: '"1"' });
      expect(first.status, JSON.stringify(first.body)).toBe(202);
      await websiteRules(h).runPreview(first.body.data.previewId);
      await confirmAndApply(first.body.data.previewId);

      const stale = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'change', productRuleId: rule.id, definition: BLUE }, ifMatch: '"1"' });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe(ERROR_CODES.VERSION_CONFLICT);
      const current = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'change', productRuleId: rule.id, definition: BLUE }, ifMatch: '"2"' });
      expect(current.status, JSON.stringify(current.body)).toBe(202);
    });

    describe('a write evaluated under an earlier version of the rule (issue #3649)', () => {
      /** A channel on BLUE, and a change to RED to confirm while something else runs. */
      async function onBlue(prefix: string): Promise<{ channel: string; ruleId: string; blue: string }> {
        const channel = await createChannel(h, prefix);
        const blue = await createProduct(h, { color: 'blue' });
        const rule = await createRule();
        await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
        expect(await isMember(h, channel, blue)).toBe(true);
        return { channel, ruleId: rule.id, blue };
      }

      /** The product takes the colour of another; no event, so nothing marks it. */
      const recolour = (productId: string, like: string) =>
        h.orm.em
          .fork()
          .getConnection()
          .execute(`update "products" set "attribute_values" = (select "attribute_values" from "products" where "id" = ?) where "id" = ?`, [like, productId]);

      /** A pass's fence that confirms `change` before the first batch of the pass writes. */
      function confirming(change: string) {
        const state = { confirmed: false };
        const assertCurrent = async (): Promise<void> => {
          if (state.confirmed) return;
          state.confirmed = true;
          expect((await confirm(change)).status).toBe(202);
        };
        return { state, fence: { assertCurrent } };
      }

      it('the hourly check adds and removes nothing by the conditions it read before the change', async () => {
        const { channel, ruleId, blue } = await onBlue('wr-old-hourly');
        const added = await createProduct(h, { color: 'blue' });
        const red = await createProduct(h, { color: 'red' });
        await recolour(blue, red);
        // Under BLUE `added` joins and the product that turned red leaves; under RED neither moves,
        // so the snapshot has a row for neither and nothing but the check could write them.
        const change = await readyPreview({ kind: 'change', productRuleId: ruleId, definition: RED });
        const moved = (await previewChanges(h, change)).map((row) => row.split(':')[1]);
        expect(moved).toContain(red);
        expect(moved).not.toContain(added);
        expect(moved).not.toContain(blue);

        const { state, fence } = confirming(change);
        const { events, stop } = recordMembershipEvents(h);
        try {
          await websiteRulesFenced(h).reconcileAll(fence);
        } finally {
          stop();
        }
        expect(state.confirmed).toBe(true);
        expect(await isMember(h, channel, red)).toBe(true);
        expect(await isMember(h, channel, added)).toBe(false);
        expect(await isMember(h, channel, blue)).toBe(true);
        // Nor for a moment in between.
        expect(events.filter((e) => e.channelId === channel && [added, blue].includes(e.entityId))).toEqual([]);
      });

      it('a marked product is evaluated again under the new conditions, not forgotten', async () => {
        const { channel, ruleId } = await onBlue('wr-old-marked');
        const red = await createProduct(h, { color: 'red' });
        const turnsRed = await createProduct(h, { color: 'green' });
        const change = await readyPreview({ kind: 'change', productRuleId: ruleId, definition: RED });
        // After the snapshot: one product that only BLUE selects, and one that only RED does.
        const added = await createProduct(h, { color: 'blue' });
        await recolour(turnsRed, red);
        await websiteRules(h).markProducts([added, turnsRed]);

        const { state, fence } = confirming(change);
        await websiteRulesFenced(h).evaluateMarked(fence);
        expect(state.confirmed).toBe(true);
        expect(await isMember(h, channel, added)).toBe(false);
        expect(await isMember(h, channel, turnsRed)).toBe(true);
      });

      it('the snapshot of a change that another change followed writes nothing', async () => {
        const { channel, ruleId, blue } = await onBlue('wr-old-snapshot');
        const red = await createProduct(h, { color: 'red' });
        const toRed = await readyPreview({ kind: 'change', productRuleId: ruleId, definition: RED });
        expect((await confirm(toRed)).status).toBe(202);
        const back = await readyPreview({ kind: 'change', productRuleId: ruleId, definition: BLUE });
        expect((await confirm(back)).status).toBe(202);

        expect(await websiteRules(h).applyPreview(toRed)).toEqual({ applied: 0 });
        expect(await previewChanges(h, toRed)).toEqual([]);
        await websiteRules(h).applyPreview(back);
        expect(await isMember(h, channel, red)).toBe(false);
        expect(await isMember(h, channel, blue)).toBe(true);
      });
    });

    it('detach keeps the membership, clears the channel’s admissions and ungoverns the channel (FR-058)', async () => {
      const channel = await createChannel(h, 'wr-detach');
      const blue = await createProduct(h, { color: 'blue' });
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
      expect(await admissions(h, channel)).toContain(blue);
      const before = await channelMembers(h, channel);

      const res = await call(h, 'DELETE', `/website-rules/attachments/${channel}`);
      expect(res.status).toBe(204);
      expect(await channelMembers(h, channel)).toEqual(before);
      expect(await admissions(h, channel)).toEqual([]);
      const green = await createProduct(h, { color: 'green' });
      expect(await membershipPort(h).addToChannel(channel, 'product', green, { onGoverned: 'refuse' })).toEqual({ changed: true });
      expect((await call(h, 'DELETE', `/website-rules/attachments/${channel}`)).status).toBe(404);
    });

    it('an attached rule cannot be deleted; a detached one can', async () => {
      const channel = await createChannel(h, 'wr-del');
      const rule = await createRule();
      await confirmAndApply(await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }));
      const refused = await call(h, 'DELETE', `/product-rules/${rule.id}`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe(E.PRODUCT_RULE_ATTACHED);
      expect((await call(h, 'DELETE', `/website-rules/attachments/${channel}`)).status).toBe(204);
      expect((await call(h, 'DELETE', `/product-rules/${rule.id}`)).status).toBe(204);
    });
  });

  it('no rule ⇒ nothing moves (US4-1, FR-052)', async () => {
    await clearWebsiteRules(h);
    const snapshot = async () =>
      (await h.orm.em.fork().getConnection().execute<Array<{ n: number }>>(`select count(*)::int as n from "sales_channel_products"`))[0]!.n;
    const before = await snapshot();
    expect(await websiteRules(h).reconcileAll()).toEqual({ changed: 0 });
    expect(await websiteRules(h).evaluateMarked()).toEqual({ evaluated: 0, changed: 0 });
    expect(await snapshot()).toBe(before);
  });

  describe('TM-11 — who may confirm, and the preview bounds', () => {
    it('only the administrator who created the preview may read or confirm it', async () => {
      const channel = await createChannel(h, 'wr-owner');
      const rule = await createRule();
      const id = await readyPreview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      expect((await call(h, 'GET', `/website-rules/previews/${id}`, { cookies: manager.cookies })).status).toBe(404);
      const res = await confirm(id, manager.cookies);
      expect(res.status).toBe(404);
      expect((await call(h, 'GET', '/overview')).body.data.websiteRuleAttachments.some((a: { salesChannelId: string }) => a.salesChannelId === channel)).toBe(false);
    });

    it('caps concurrent previews per administrator, and the snapshot table', async () => {
      const channel = await createChannel(h, 'wr-cap');
      const rule = await createRule();
      expect(websiteRules(h).limits.maxConcurrentPreviewsPerAdmin).toBe(3);
      for (let i = 0; i < 3; i += 1) await preview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }, manager.cookies);
      const fourth = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] }, cookies: manager.cookies });
      expect(fourth.status).toBe(409);
      expect(fourth.body.error.code).toBe(E.WEBSITE_RULE_PREVIEW_LIMIT);

      const full = websiteRules(h)
        .withLimits({ maxPreviewChanges: 0 })
        .createPreview(randomUUID(), { kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      await expect(full).rejects.toMatchObject({ statusCode: 409, code: E.WEBSITE_RULE_PREVIEW_LIMIT });
    });

    it('a preview whose snapshot would pass the cap fails rather than writing past it', async () => {
      const channel = await createChannel(h, 'wr-cap2');
      await createProduct(h, { color: 'blue' });
      const rule = await createRule();
      const id = await preview({ kind: 'attach', productRuleId: rule.id, salesChannelIds: [channel] });
      const [row] = await h.orm.em.fork().getConnection().execute<Array<{ n: number }>>(`select count(*)::int as n from "website_rule_preview_changes"`);
      await websiteRules(h).withLimits({ maxPreviewChanges: row!.n }).runPreview(id);
      expect((await call(h, 'GET', `/website-rules/previews/${id}`)).body.data.status).toBe('failed');
      expect(await previewChanges(h, id)).toEqual([]);
    });
  });
});
