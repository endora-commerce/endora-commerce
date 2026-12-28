import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import {
  WR_EVALUATE_JOB,
  createPresenceEpochs,
  createWebsiteRulePassLock,
  runWebsiteRuleJob,
  type WebsiteRuleWork,
} from '../../../../packages/modules/product_visibility_rules/src/backend/workers/website-rule-worker.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import { ADMIN, BASE, call } from './fixtures.js';
import {
  clearWebsiteRules,
  channelMembers,
  createChannel,
  createProduct,
  websiteRules,
  websiteRulesFenced,
} from './website-rule-fixtures.js';

/**
 * `product_visibility_rules` off-state — the website rule (spec 202 T061; FR-073, R-15). While
 * the module is off, on either axis:
 *
 *  * every rule and website-rule route answers `MODULE_DISABLED` (`ctx.routes`);
 *  * `productRuleGovernancePort` refuses with `MODULE_DISABLED` (`providePort`);
 *  * the catalogue-event subscriber does not run (`ctx.subscribe`): a product change marks nothing,
 *    so nothing is evaluated, and memberships stay as last computed;
 *  * the worker is attached with `ctx.worker`, so its jobs wait (the platform's worker gate, held
 *    by its own tests; the shared harness runs no worker) — and every process records that it saw
 *    the module off, so the first evaluation poll after it is back reconciles every governed
 *    channel, however short the pause, and the poll after that does not;
 *  * rules, attachments and admissions are kept, and govern again once back.
 */
const UNKNOWN = '00000000-0000-4000-8000-000000000193';

describe('product_visibility_rules off-state — website rule (spec 202, T061)', () => {
  let h: BackendServerHandle;
  let channel: string;
  let ruleId: string;
  const sql = <T = Record<string, unknown>>(s: string, params: unknown[] = []) => h.orm.em.fork().getConnection().execute<T[]>(s, params);
  const count = async (table: string) => (await sql<{ n: number }>(`select count(*)::int as n from "${table}"`))[0]!.n;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as PlatformLogger;
  /** One evaluation poll as the worker runs it; answers how many reconciles it ran. */
  async function evaluationPoll(): Promise<number> {
    // The composed service itself, so the real pass lock's fence reaches every membership batch.
    const service = websiteRulesFenced(h);
    let reconciles = 0;
    const work: WebsiteRuleWork = {
      runPreview: (id) => service.runPreview(id),
      applyPreview: (id, fence) => service.applyPreview(id, fence),
      evaluateMarked: (fence) => service.evaluateMarked(fence),
      reconcileAll: (fence) => ((reconciles += 1), service.reconcileAll(fence)),
    };
    expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, work, log, createPresenceEpochs(h.redis), createWebsiteRulePassLock(() => h.em(), log))).toBe('ran');
    return reconciles;
  }
  const port = () => (h.container as unknown as { resolve<T>(n: string): T }).resolve<{ governedChannels(): Promise<unknown> }>('productRuleGovernancePort');

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearWebsiteRules(h);
    channel = await createChannel(h, 'off-wr');
    await createProduct(h, { color: 'blue' });
    const rule = await call(h, 'POST', '/product-rules', {
      payload: { name: `Off ${Date.now()}`, definition: { match: 'all', conditions: [{ kind: 'attribute_choice', attributeKey: 'color', optionKeys: ['blue'] }] } },
    });
    ruleId = rule.body.data.id;
    const preview = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'attach', productRuleId: ruleId, salesChannelIds: [channel] } });
    await websiteRules(h).runPreview(preview.body.data.previewId);
    expect((await call(h, 'POST', `/website-rules/previews/${preview.body.data.previewId}/confirm`)).status).toBe(202);
    await websiteRules(h).applyPreview(preview.body.data.previewId);
  }, 5 * 60_000);

  afterAll(async () => {
    await clearWebsiteRules(h);
    await teardownBackendServer(h);
  });

  it('is absent from every rule route while off, on both axes, and restored after', async () => {
    await expectModuleAbsent(h, 'product_visibility_rules', {
      // Every write probe is one the module refuses while on (unknown ids, an empty name), so the
      // harness's before / restored passes change nothing.
      routes: [
        { url: `${BASE}/attributes`, cookies: ADMIN },
        { url: `${BASE}/product-rules/${ruleId}`, cookies: ADMIN },
        { method: 'POST', url: `${BASE}/product-rules`, cookies: ADMIN, payload: { name: '', definition: {} } },
        { method: 'PATCH', url: `${BASE}/product-rules/${UNKNOWN}`, cookies: ADMIN, payload: { name: 'Renamed while off' } },
        { method: 'DELETE', url: `${BASE}/product-rules/${UNKNOWN}`, cookies: ADMIN },
        { method: 'POST', url: `${BASE}/website-rules/previews`, cookies: ADMIN, payload: { kind: 'attach', productRuleId: UNKNOWN, salesChannelIds: [UNKNOWN] } },
        { url: `${BASE}/website-rules/previews/${UNKNOWN}`, cookies: ADMIN },
        { method: 'POST', url: `${BASE}/website-rules/previews/${UNKNOWN}/confirm`, cookies: ADMIN },
        { url: `${BASE}/website-rules/attachments/${UNKNOWN}/left-off`, cookies: ADMIN },
        { method: 'DELETE', url: `${BASE}/website-rules/attachments/${UNKNOWN}`, cookies: ADMIN },
      ],
      adminPresence: { cookies: ADMIN },
    });
  });

  it.each(['deactivated', 'platform-unavailable'] as const)(
    'while %s: no mark, no evaluation, the port refuses, memberships and rows kept',
    async (axis) => {
      // Settle any presence change recorded before this case: a steady poll reconciles nothing.
      await evaluationPoll();
      expect(await evaluationPoll()).toBe(0);
      const members = await channelMembers(h, channel);
      expect(members.length).toBeGreaterThan(0);
      const rows = { rules: await count('product_rules'), attachments: await count('website_rule_attachments'), admissions: await count('website_rule_admissions') };
      const joiner = await createProduct(h, { color: 'blue' });
      await sql(`delete from "website_rule_stale_products"`);

      await withModuleOff('product_visibility_rules', axis, async () => {
        h.eventBus.emit('product.created.v1' as never, { eventId: 'x', occurredAt: new Date().toISOString(), productId: joiner } as never);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(await count('website_rule_stale_products')).toBe(0);
        expect(() => port().governedChannels()).toThrow(/disabled|MODULE_DISABLED/i);
        expect(await channelMembers(h, channel)).toEqual(members);
      });

      expect(await channelMembers(h, channel)).toEqual(members);
      expect({ rules: await count('product_rules'), attachments: await count('website_rule_attachments'), admissions: await count('website_rule_admissions') }).toEqual(rows);
      // Back on, seconds later: the rule governs again, and the first poll reconciles — admitting
      // the product whose creation went unmarked while off. The poll after it only evaluates.
      expect(await port().governedChannels()).toEqual([expect.objectContaining({ salesChannelId: channel, productRuleId: ruleId })]);
      // The recorder bumps asynchronously after each presence install; wait for the epoch to move.
      const epochs = createPresenceEpochs(h.redis);
      for (let i = 0; i < 40 && (await epochs.presenceEpoch()) === (await epochs.reconciledEpoch()); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(await evaluationPoll()).toBe(1);
      expect(await channelMembers(h, channel)).toContain(joiner);
      expect(await evaluationPoll()).toBe(0);
    },
  );
});
