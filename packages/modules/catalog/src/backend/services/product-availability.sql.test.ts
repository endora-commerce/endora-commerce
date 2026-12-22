import { describe, expect, it } from 'vitest';
import { availabilityCondition, audienceCaseSql, ruleExcludedAvailabilityCondition } from './product-availability.sql.js';

/**
 * Feature 163 (T032) — the shape of `availabilityCondition`: a description with
 * one placeholder per bound value, in order, and no value spliced into the text.
 * Its meaning is held to the rule by `availability-parity.test.ts` [PG].
 */

const membership = {
  entityIdsInChannelSubquery: (channelId: string) => ({
    sql: 'select product_id from sales_channel_products where sales_channel_id = ?',
    params: [channelId],
  }),
};
const NOW = new Date('2031-06-15T12:00:00.000Z');
const CHANNEL = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';

const placeholders = (sql: string): number => (sql.match(/\?/g) ?? []).length;

describe('availabilityCondition', () => {
  it('binds membership, channel, channel, language, now, now, then the audience — one `?` each', () => {
    const condition = availabilityCondition(
      {
        channelId: CHANNEL,
        languageCode: 'de-DE',
        channelLanguages: ['pl-PL', 'de-DE'],
        audience: { organizationId: ORG, authenticated: true },
        now: NOW,
      },
      membership,
    );
    const sql = condition.sql('p0');
    expect(condition.params).toEqual([
      CHANNEL,
      CHANNEL,
      CHANNEL,
      'de-DE',
      NOW.toISOString(),
      NOW.toISOString(),
      JSON.stringify([ORG]),
    ]);
    expect(placeholders(sql)).toBe(condition.params.length);
    expect(sql).not.toContain(CHANNEL);
    expect(sql).not.toContain(ORG);
    expect(sql).toContain('p0.deleted_at is null and p0.archived_at is null');
    expect(sql).toContain("coalesce(cl.status, c.status, p0.status) = 'active'");
  });

  it('reads the product columns of the row it filters, never a second scan of `products` (issue #2845)', () => {
    const scope = {
      channelId: CHANNEL,
      languageCode: 'pl-PL',
      channelLanguages: ['pl-PL'],
      audience: { organizationId: ORG, authenticated: true },
      now: NOW,
    };
    for (const condition of [availabilityCondition(scope, membership), ruleExcludedAvailabilityCondition(scope)]) {
      expect(condition.sql('p0')).not.toMatch(/\b(from|join) products\b/);
      expect(condition.sql('p0')).toContain('p0.allowed_organization_ids');
    }
  });

  it.each(['c', 'cl', 'one', 'CL'])('refuses the alias `%s`, which it uses itself', (alias) => {
    const condition = ruleExcludedAvailabilityCondition({
      channelId: CHANNEL,
      languageCode: 'pl-PL',
      channelLanguages: ['pl-PL'],
      audience: { organizationId: null, authenticated: false },
      now: NOW,
    });
    expect(() => condition.sql(alias)).toThrow(/reserved/);
    expect(() => condition.joined(alias)).toThrow(/reserved/);
  });

  it('states the same rule joined, for a statement that wants every match (issue #2845)', () => {
    const scope = {
      channelId: CHANNEL,
      languageCode: 'pl-PL',
      channelLanguages: ['pl-PL'],
      audience: { organizationId: ORG, authenticated: true },
      now: NOW,
    };
    for (const condition of [availabilityCondition(scope, membership), ruleExcludedAvailabilityCondition(scope)]) {
      const { joins, where } = condition.joined('p');
      expect(placeholders(joins.sql)).toBe(joins.params.length);
      expect(placeholders(where.sql)).toBe(where.params.length);
      // The joins are the filter's own, and so is every clause the joined form puts in its `where`.
      expect(condition.sql('p')).toContain(joins.sql);
      const [own, effective] = where.sql.slice(1, -1).split(' and coalesce(');
      expect(condition.sql('p')).toContain(own);
      expect(condition.sql('p')).toContain(`coalesce(${effective}`);
      expect([...joins.params, ...where.params].map(String).sort()).toEqual(condition.params.map(String).sort());
    }
    const nothing = availabilityCondition({ ...scope, languageCode: 'fr-FR' }, membership).joined('p');
    expect(nothing).toEqual({ joins: { sql: '', params: [] }, where: { sql: 'false', params: [] } });
  });

  it('an anonymous audience binds no organisation and never matches an allow-list', () => {
    const condition = availabilityCondition(
      {
        channelId: CHANNEL,
        languageCode: 'pl-PL',
        channelLanguages: ['pl-PL'],
        audience: { organizationId: null, authenticated: false },
        now: NOW,
      },
      membership,
    );
    expect(placeholders(condition.sql('p'))).toBe(condition.params.length);
    expect(condition.params).toHaveLength(6);
  });

  it('a language the channel does not offer matches nothing, without reading a row', () => {
    const condition = availabilityCondition(
      {
        channelId: CHANNEL,
        languageCode: 'fr-FR',
        channelLanguages: ['pl-PL', 'de-DE'],
        audience: { organizationId: null, authenticated: false },
        now: NOW,
      },
      membership,
    );
    expect(condition.sql('p')).toBe('false');
    expect(condition.params).toEqual([]);
  });
});

describe('audienceCaseSql', () => {
  it('follows isProductVisibleTo branch for branch', () => {
    const { sql, params } = audienceCaseSql('v', 'a', { organizationId: ORG, authenticated: true });
    expect(sql).toBe(
      "(case when (case when jsonb_typeof(a) = 'array' then jsonb_array_length(a) else 0 end) > 0 " +
        "then a @> ?::jsonb when v = 'organization_restricted' then false " +
        "when v = 'logged_in_only' then true else true end)",
    );
    expect(params).toEqual([JSON.stringify([ORG])]);
  });
});

/**
 * Spec 202 T091a (FR-090, FR-091; owner H2 A, N1) — the condition a product the website rule leaves
 * out is re-judged by: no membership clause, the channel cell's status over the global one, and no
 * channel × language row. Its meaning against Postgres is
 * `availability-admit-rule-excluded.contract.test.ts` [PG].
 */
describe('ruleExcludedAvailabilityCondition', () => {
  const scope = {
    channelId: CHANNEL,
    languageCode: 'de-DE',
    channelLanguages: ['pl-PL', 'de-DE'],
    audience: { organizationId: ORG, authenticated: true },
    now: NOW,
  };

  it('binds channel, now, now, then the audience — no membership and no language', () => {
    const condition = ruleExcludedAvailabilityCondition(scope);
    const sql = condition.sql('p');
    expect(condition.params).toEqual([CHANNEL, NOW.toISOString(), NOW.toISOString(), JSON.stringify([ORG])]);
    expect(placeholders(sql)).toBe(condition.params.length);
    expect(sql).toContain('p.deleted_at is null and p.archived_at is null');
    expect(sql).toContain("coalesce(c.status, p.status) = 'active'");
    expect(sql).not.toContain('product_channel_language_scopes');
    expect(sql).not.toContain('sales_channel_products');
    expect(sql).not.toContain('de-DE');
  });

  it('a language the channel does not offer still matches nothing', () => {
    const condition = ruleExcludedAvailabilityCondition({ ...scope, languageCode: 'fr-FR' });
    expect(condition.sql('p')).toBe('false');
    expect(condition.params).toEqual([]);
  });
});
