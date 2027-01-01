import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ProductAvailabilityService, type RuleExcludedSource } from './product-availability.service.js';

/**
 * Spec 202 T091a (FR-090, FR-091; contracts/ports.md §6) — `filterAvailable`'s second pass, without
 * a database: the governance source is asked only with the flag, only about the ids today's answer
 * dropped, and only those it names are re-judged by the rule-excluded condition. What the two
 * conditions mean against Postgres is `availability-admit-rule-excluded.contract.test.ts` [PG].
 */
const CHANNEL = '11111111-1111-4111-8111-111111111111';
const MEMBER = 'aaaaaaaa-0000-4000-8000-000000000001';
const EXCLUDED = 'aaaaaaaa-0000-4000-8000-000000000002';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000003';
const AUDIENCE = { organizationId: null, authenticated: true } as const;

/** The ids a statement asks about: its one array parameter, wherever the condition's own values put it. */
const askedIds = (params: readonly unknown[]): string =>
  String(params.find((param) => typeof param === 'string' && param.startsWith('{')));

function rig(ruleExcluded?: RuleExcludedSource) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const em = {
    execute: async (sql: string, params: unknown[]) => {
      statements.push({ sql, params });
      const ids = askedIds(params).replace(/[{}"]/g, '').split(',').filter(Boolean);
      // The membership condition answers the member; the rule-excluded one every id it is asked about.
      return (sql.includes('sales_channel_products') ? ids.filter((id) => id === MEMBER) : ids).map((id) => ({ id }));
    },
  } as unknown as EntityManager;
  const service = new ProductAvailabilityService(
    () => em,
    { entityIdsInChannelSubquery: () => ({ sql: 'select product_id from sales_channel_products where sales_channel_id = ?', params: [CHANNEL] }) } as never,
    { getById: async () => ({ id: CHANNEL, languages: ['pl-PL'], defaultLanguage: 'pl-PL' }) } as never,
    ruleExcluded,
  );
  return { service, statements };
}

describe('filterAvailable — admitRuleExcluded (spec 202, T091a)', () => {
  it('without the flag the source is never asked and the answer is today’s', async () => {
    const source = vi.fn<RuleExcludedSource>(async (_c, ids) => new Set(ids));
    const { service, statements } = rig(source);
    expect(await service.filterAvailable([MEMBER, EXCLUDED], { channelId: CHANNEL, languageCode: null, audience: AUDIENCE })).toEqual(
      new Set([MEMBER]),
    );
    expect(source).not.toHaveBeenCalled();
    expect(statements).toHaveLength(1);
  });

  it('with the flag the source is asked about the dropped ids only, and only those it names are re-judged', async () => {
    const source = vi.fn<RuleExcludedSource>(async () => new Set([EXCLUDED]));
    const { service, statements } = rig(source);
    const answer = await service.filterAvailable([MEMBER, EXCLUDED, OTHER], {
      channelId: CHANNEL,
      languageCode: null,
      audience: AUDIENCE,
      admitRuleExcluded: true,
    });
    expect(answer).toEqual(new Set([MEMBER, EXCLUDED]));
    expect(source).toHaveBeenCalledWith(CHANNEL, [EXCLUDED, OTHER]);
    expect(statements).toHaveLength(2);
    expect(statements[1]!.sql).not.toContain('sales_channel_products');
    expect(askedIds(statements[1]!.params)).toContain(EXCLUDED);
    expect(askedIds(statements[1]!.params)).not.toContain(OTHER);
  });

  it('an id the source names that today’s answer kept or nobody asked about is not re-judged', async () => {
    const { service, statements } = rig(async () => new Set([MEMBER, 'aaaaaaaa-0000-4000-8000-0000000000ff']));
    expect(
      await service.filterAvailable([MEMBER, EXCLUDED], { channelId: CHANNEL, languageCode: null, audience: AUDIENCE, admitRuleExcluded: true }),
    ).toEqual(new Set([MEMBER]));
    expect(statements).toHaveLength(1);
  });

  it('with no source composed the flag changes nothing', async () => {
    const { service, statements } = rig();
    expect(
      await service.filterAvailable([MEMBER, EXCLUDED], { channelId: CHANNEL, languageCode: null, audience: AUDIENCE, admitRuleExcluded: true }),
    ).toEqual(new Set([MEMBER]));
    expect(statements).toHaveLength(1);
  });

  it('a failing source fails the read: nothing is admitted on an error', async () => {
    const failure = new Error('governance read failed');
    const { service } = rig(async () => {
      throw failure;
    });
    await expect(
      service.filterAvailable([MEMBER, EXCLUDED], { channelId: CHANNEL, languageCode: null, audience: AUDIENCE, admitRuleExcluded: true }),
    ).rejects.toBe(failure);
  });
});
