import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { UrlRedirectNotFoundPath } from '../entities/url-redirect-not-found-path.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { naturalKeyHash } from '../services/natural-key.js';
import type { NormalizedRule } from '../services/rule-validator.js';
import { makeDismissNotFoundCommand } from './not-found.commands.js';
import { makeCreateRuleCommand } from './rule.commands.js';

/**
 * `specs/213-url-redirects/` T096 (FR-034, FR-040; research R-10) and T137 (review N7) — the
 * not-found log's writes on the real {@link CommandBus}: `url_redirect.not_found.dismiss` marks an
 * entry dismissed with one audit entry; a rule created from an entry (`notFoundEntryId`, origin
 * `not_found_log`) resolves that entry in the rule's own transaction, so a refused rule leaves it
 * open. An entry that does not exist, or belongs to a channel the rule does not cover, answers
 * `400 VALIDATION_FAILED` with `details.field: 'notFoundEntryId'` — the platform's status for that
 * code.
 */

const CHANNEL_A = '21300000-0000-4000-8000-0000000096a0';
const CHANNEL_B = '21300000-0000-4000-8000-0000000096b0';
const RULE_1 = '21300000-0000-4000-8000-000000009601';
const RULE_2 = '21300000-0000-4000-8000-000000009602';
const ENTRY = '21300000-0000-4000-8000-0000000096e1';
const MISSING = '21300000-0000-4000-8000-0000000096e9';

function normalized(overrides: Partial<NormalizedRule> = {}): NormalizedRule {
  const base = {
    salesChannelId: CHANNEL_A as string | null,
    languageCode: null,
    matchType: 'exact' as const,
    sourcePath: '/old-x',
    sourcePathFolded: '/old-x',
    sourceQuery: null,
    sourceQueryKey: '',
    sourceDisplay: '/old-x',
    queryHandling: 'ignore' as const,
    applies: 'always' as const,
    statusCode: 301 as const,
    targetKind: 'path' as const,
    targetPath: '/new-x',
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    note: null,
    ...overrides,
  };
  return {
    ...base,
    naturalKeyHash: naturalKeyHash({
      salesChannelId: base.salesChannelId,
      languageCode: base.languageCode,
      matchType: base.matchType,
      sourcePath: base.sourcePath,
      sourceQueryKey: base.sourceQueryKey,
    }),
  };
}

function entry(overrides: Partial<UrlRedirectNotFoundPath> = {}): UrlRedirectNotFoundPath {
  return Object.assign(new UrlRedirectNotFoundPath(), {
    id: ENTRY,
    salesChannelId: CHANNEL_A,
    path: '/old-x',
    truncated: false,
    hits: '40',
    firstSeenAt: new Date('2026-12-01T00:00:00Z'),
    lastSeenAt: new Date('2026-12-19T00:00:00Z'),
    dismissedAt: null,
    resolvedRuleId: null,
    ...overrides,
  });
}

/** One transaction's view: writes are staged and land on `flush`, and a thrown Command lands nothing. */
function harness(seed: { rules?: UrlRedirectRule[]; entries?: UrlRedirectNotFoundPath[] } = {}) {
  const tables = new Map<unknown, object[]>([
    [UrlRedirectRule, [...(seed.rules ?? [])]],
    [UrlRedirectNotFoundPath, [...(seed.entries ?? [])]],
  ]);
  const audits: Array<Record<string, unknown>> = [];
  const matches = (row: object, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => (row as Record<string, unknown>)[key] === value);

  const transaction = () => {
    const staged: Array<[unknown, object]> = [];
    const changes: Array<() => void> = [];
    const snapshot = new Map<object, Record<string, unknown>>();
    const track = (row: object) => {
      if (!snapshot.has(row)) snapshot.set(row, { ...(row as Record<string, unknown>) });
      return row;
    };
    const em = {
      async findOne(entity: unknown, where: Record<string, unknown>) {
        const row = (tables.get(entity) ?? []).find((candidate) => matches(candidate, where));
        return row === undefined ? null : track(row);
      },
      create(entity: unknown, data: object) {
        return Object.assign(entity === UrlRedirectRule ? new UrlRedirectRule() : new UrlRedirectNotFoundPath(), data);
      },
      persist(row: object) {
        staged.push([row instanceof UrlRedirectRule ? UrlRedirectRule : UrlRedirectNotFoundPath, row]);
        return em;
      },
      async flush() {
        for (const [entity, row] of staged.splice(0)) changes.push(() => tables.get(entity)?.push(row));
      },
    };
    return {
      em,
      commit: () => changes.forEach((apply) => apply()),
      rollback: () => snapshot.forEach((values, row) => Object.assign(row, values)),
    };
  };

  const orm = {
    em: {
      fork: () => ({
        async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
          const tx = transaction();
          try {
            const result = await cb(tx.em as unknown as EntityManager);
            tx.commit();
            return result;
          } catch (err) {
            tx.rollback();
            throw err;
          }
        },
      }),
    },
  } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('a not-found write recorded its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>());
  return {
    bus,
    audits,
    rules: () => tables.get(UrlRedirectRule) as UrlRedirectRule[],
    entries: () => tables.get(UrlRedirectNotFoundPath) as UrlRedirectNotFoundPath[],
  };
}

const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('url_redirects unit test: not-found commands', fn);

describe('url_redirect.not_found.dismiss (213 T096)', () => {
  it('marks the entry dismissed and records one audit entry with the marker before and after', async () => {
    const h = harness({ entries: [entry()] });
    const result = await asAdmin(() => h.bus.run(makeDismissNotFoundCommand({ id: ENTRY })));
    expect(result.dismissedAt).toBeInstanceOf(Date);
    expect(h.entries()[0]?.dismissedAt).toBeInstanceOf(Date);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'url_redirect.not_found.dismiss',
      objectType: 'url_redirect_not_found_path',
      objectId: ENTRY,
      stateBefore: { salesChannelId: CHANNEL_A, path: '/old-x', dismissedAt: null },
      stateAfter: { salesChannelId: CHANNEL_A, path: '/old-x' },
    });
    expect((h.audits[0]?.['stateAfter'] as { dismissedAt: unknown }).dismissedAt).toEqual(expect.any(String));
  });

  it('keeps the first dismissal of an entry dismissed twice', async () => {
    const first = new Date('2026-12-18T00:00:00Z');
    const h = harness({ entries: [entry({ dismissedAt: first })] });
    const result = await asAdmin(() => h.bus.run(makeDismissNotFoundCommand({ id: ENTRY })));
    expect(result.dismissedAt).toEqual(first);
  });

  it('answers 404 for an entry that does not exist, and records nothing', async () => {
    const h = harness();
    await expect(asAdmin(() => h.bus.run(makeDismissNotFoundCommand({ id: MISSING })))).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: { notFoundEntryId: MISSING },
    });
    expect(h.audits).toHaveLength(0);
  });
});

describe('a rule created from a not-found entry (213 T096, T137)', () => {
  it('resolves the entry in the rule\'s own transaction, with origin not_found_log', async () => {
    const h = harness({ entries: [entry()] });
    await asAdmin(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'not_found_log', notFoundEntryId: ENTRY })));
    expect(h.rules()[0]).toMatchObject({ id: RULE_1, origin: 'not_found_log' });
    expect(h.entries()[0]?.resolvedRuleId).toBe(RULE_1);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]?.['stateAfter']).toMatchObject({ origin: 'not_found_log', notFoundEntryId: ENTRY });
  });

  it('leaves the entry open when the rule is refused', async () => {
    const holder = Object.assign(new UrlRedirectRule(), { ...normalized(), id: RULE_2, origin: 'manual', version: 1 });
    const h = harness({ rules: [holder], entries: [entry()] });
    await expect(
      asAdmin(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'not_found_log', notFoundEntryId: ENTRY }))),
    ).rejects.toMatchObject({ code: 'URL_REDIRECT_SOURCE_TAKEN' });
    expect(h.entries()[0]?.resolvedRuleId).toBeNull();
  });

  it.each([
    ['does not exist', [] as UrlRedirectNotFoundPath[]],
    ['belongs to another channel', [entry({ salesChannelId: CHANNEL_B })]],
  ])('answers 400 VALIDATION_FAILED naming notFoundEntryId when the entry %s (T137)', async (_case, entries) => {
    const h = harness({ entries });
    await expect(
      asAdmin(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'not_found_log', notFoundEntryId: ENTRY }))),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED', details: { field: 'notFoundEntryId', notFoundEntryId: ENTRY } });
    expect(h.rules()).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });

  it('resolves an entry of any channel from an all-channels rule', async () => {
    const h = harness({ entries: [entry({ salesChannelId: CHANNEL_B })] });
    await asAdmin(() =>
      h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized({ salesChannelId: null }), origin: 'not_found_log', notFoundEntryId: ENTRY })),
    );
    expect(h.entries()[0]?.resolvedRuleId).toBe(RULE_1);
  });
});
