import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { websiteRuleSweepDeletedChannelsCommand } from './website-rule-commands.js';

/**
 * `product_visibility.website_rule.sweep_deleted_channels`, run as a Command (Constitution XIII,
 * FR-070). The service runs it only when it saw a gone channel, but another sweep — a second
 * delivery of the channel's deletion event, the hourly reconcile — may have removed the rows in
 * between: that lost race, like an empty set, removes nothing and must record nothing
 * (`skipAudit`). A sweep that removes rows is audited with the channels, their attachments and the
 * admission count, and names no administrator.
 */

const A = '33333333-3333-4333-8333-333333333333';
const B = '44444444-4444-4444-8444-444444444444';
const RULE = '55555555-5555-4555-8555-555555555555';

function harness(stored: { attachments: string[]; admissions: string[] }) {
  const params: unknown[][] = [];
  const deleted: string[] = [];
  const em = {
    find: async (_entity: unknown, where: { salesChannelId: { $in: string[] } }) =>
      stored.attachments
        .filter((id) => where.salesChannelId.$in.includes(id))
        .map((id) => ({ salesChannelId: id, productRuleId: RULE, appliedRuleVersion: 2 })),
    getConnection: () => ({
      execute: async (_sql: string, values: unknown[]) => {
        params.push(values);
        const wanted = String(values[0]).replace(/[{}]/g, '').split(',').filter(Boolean);
        return stored.admissions.filter((id) => wanted.includes(id)).map((id) => ({ sales_channel_id: id }));
      },
    }),
    getTransactionContext: () => undefined,
    nativeDelete: async (entity: { name: string }, where: { salesChannelId: { $in: string[] } }) => {
      const rows = entity.name === 'WebsiteRuleAttachment' ? stored.attachments : stored.admissions;
      const hit = rows.filter((id) => where.salesChannelId.$in.includes(id));
      deleted.push(...hit.map((id) => `${entity.name}:${id}`));
      return hit.length;
    },
  } as unknown as EntityManager;
  const ctx = { em } as unknown as CommandContext;
  return { ctx, params, deleted };
}

describe('websiteRuleSweepDeletedChannelsCommand', () => {
  it('records nothing for an empty set', async () => {
    const h = harness({ attachments: [], admissions: [] });
    const out = await websiteRuleSweepDeletedChannelsCommand([]).run(h.ctx);
    expect(out).toEqual({ result: [], before: null, after: null, skipAudit: true });
    expect(h.deleted).toEqual([]);
  });

  it('records nothing when another sweep already removed the rows (the lost race)', async () => {
    const h = harness({ attachments: [], admissions: [] });
    const out = await websiteRuleSweepDeletedChannelsCommand([A, B]).run(h.ctx);
    expect(out).toEqual({ result: [], before: null, after: null, skipAudit: true });
  });

  it('removes and audits what it found, naming the channels once, sorted', async () => {
    const h = harness({ attachments: [B], admissions: [A, B, B] });
    const out = await websiteRuleSweepDeletedChannelsCommand([B, A, B]).run(h.ctx);
    expect(out).not.toHaveProperty('skipAudit');
    expect(out).toMatchObject({
      result: [A, B],
      before: {
        salesChannelIds: [A, B],
        attachments: [{ salesChannelId: B, productRuleId: RULE, appliedRuleVersion: 2 }],
        admissionCount: 3,
      },
      after: null,
    });
    // The admissions read is bound to the deduplicated, sorted ids as one uuid array.
    expect(h.params).toEqual([[`{${A},${B}}`]]);
  });
});
