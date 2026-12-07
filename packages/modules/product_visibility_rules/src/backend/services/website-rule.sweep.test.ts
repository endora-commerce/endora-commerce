import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PRODUCT_VISIBILITY_AUDIT_ACTIONS } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { WebsiteRuleService, type WebsiteRuleServiceDeps } from './website-rule.service.js';

/**
 * The deleted-channel sweep removes operator configuration — a channel's rule attachment and its
 * admissions ledger — so it is a sensitive write (Constitution XIII, FR-070): one Command through the
 * Command Bus, one audit entry, never raw SQL outside a Command. The service decides which channels
 * are gone; the Command deletes their rows.
 */
const LIVE = '11111111-1111-4111-8111-111111111111';
const GONE = '33333333-3333-4333-8333-333333333333';

function harness(attached: readonly string[]) {
  const statements: string[] = [];
  const em = {
    fork: () => em,
    getConnection: () => ({
      execute: async (sql: string) => {
        statements.push(sql);
        return attached.map((id) => ({ sales_channel_id: id }));
      },
    }),
    transactional: async () => {
      throw new Error('the sweep wrote outside a Command');
    },
  } as unknown as EntityManager;
  const commands: Command<unknown>[] = [];
  const commandBus = {
    run: async <T>(command: Command<T>): Promise<T> => {
      commands.push(command as Command<unknown>);
      return [GONE] as T;
    },
  };
  const channels = { listAll: async () => [{ id: LIVE }] as never, getById: async () => null };
  const service = new WebsiteRuleService({
    emFactory: () => em,
    commandBus,
    channels: () => channels,
  } as unknown as WebsiteRuleServiceDeps);
  return { service, commands, statements };
}

describe('WebsiteRuleService.sweepDeletedChannels — one audited Command', () => {
  it('runs the sweep Command for the channels that no longer resolve, and writes nothing itself', async () => {
    const h = harness([LIVE, GONE]);
    expect(await h.service.sweepDeletedChannels()).toEqual([GONE]);
    expect(h.commands).toHaveLength(1);
    expect(h.commands[0]!.action).toBe(PRODUCT_VISIBILITY_AUDIT_ACTIONS.WEBSITE_RULE_SWEEP_DELETED_CHANNELS);
    expect(h.commands[0]!.action).toBe('product_visibility.website_rule.sweep_deleted_channels');
    expect(h.statements.every((sql) => !/\bdelete\b/i.test(sql))).toBe(true);
  });

  it('runs no Command when every attached channel still resolves', async () => {
    const h = harness([LIVE]);
    expect(await h.service.sweepDeletedChannels()).toEqual([]);
    expect(h.commands).toHaveLength(0);
  });

  it('runs no Command when nothing is attached or admitted', async () => {
    const h = harness([]);
    expect(await h.service.sweepDeletedChannels()).toEqual([]);
    expect(h.commands).toHaveLength(0);
  });
});
