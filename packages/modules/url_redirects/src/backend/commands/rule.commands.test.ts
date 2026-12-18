import { describe, expect, it } from 'vitest';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { URL_REDIRECTS_RULES_CHANGED_EVENT } from '@endora-commerce/contracts';
import { applyUndo, CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import type { NormalizedRule } from '../services/rule-validator.js';
import { naturalKeyHash } from '../services/natural-key.js';
import {
  makeBulkUpdateRulesCommand,
  makeCreateRuleCommand,
  makeDeleteRuleCommand,
  makeUpdateRuleCommand,
  ruleRevertHandlers,
} from './rule.commands.js';

/**
 * `specs/213-url-redirects/` T018 — the four rule Commands on the real {@link CommandBus} with a
 * recording audit port and an in-memory entity manager: exactly one audit entry each with full
 * before/after values (the records are platform-global, `specs/conventions/audit-state.md`),
 * reversible, one `url_redirects.rules.changed.v1` after commit and none on rollback, and the
 * optimistic version check.
 */

const CHANNEL_A = '21300000-0000-4000-8000-0000000018a0';
const CHANNEL_B = '21300000-0000-4000-8000-0000000018b0';
const RULE_1 = '21300000-0000-4000-8000-000000001801';
const RULE_2 = '21300000-0000-4000-8000-000000001802';
const RULE_3 = '21300000-0000-4000-8000-000000001803';

function normalized(overrides: Partial<NormalizedRule> = {}): NormalizedRule {
  const base = {
    salesChannelId: CHANNEL_A as string | null,
    languageCode: null,
    matchType: 'exact' as const,
    sourcePath: '/old-page',
    sourcePathFolded: '/old-page',
    sourceQuery: null,
    sourceQueryKey: '',
    sourceDisplay: '/Old-Page',
    queryHandling: 'ignore' as const,
    applies: 'always' as const,
    statusCode: 301 as const,
    targetKind: 'path' as const,
    targetPath: '/new-page',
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

function stored(id: string, overrides: Partial<NormalizedRule> = {}, version = 1): UrlRedirectRule {
  const rule = normalized(overrides);
  return Object.assign(new UrlRedirectRule(), {
    ...rule,
    id,
    origin: 'manual',
    version,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  });
}

function harness(rows: UrlRedirectRule[] = [], options: { readonly flushError?: Error } = {}) {
  const audits: Array<Record<string, unknown>> = [];
  const events: Array<{ name: string; payload: Record<string, unknown> }> = [];
  const pendingCreates: UrlRedirectRule[] = [];
  const pendingRemoves: UrlRedirectRule[] = [];
  const matches = (candidate: UrlRedirectRule, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
      const actual = (candidate as unknown as Record<string, unknown>)[key];
      if (value !== null && typeof value === 'object' && '$in' in (value as Record<string, unknown>)) {
        return ((value as { $in: unknown[] }).$in).includes(actual);
      }
      return actual === value;
    });
  const em = {
    async findOne(_entity: unknown, where: Record<string, unknown>) {
      return rows.find((candidate) => matches(candidate, where)) ?? null;
    },
    async find(_entity: unknown, where: Record<string, unknown> = {}) {
      return rows.filter((candidate) => matches(candidate, where));
    },
    create(_entity: unknown, data: Partial<UrlRedirectRule>) {
      return Object.assign(new UrlRedirectRule(), data);
    },
    persist(target: UrlRedirectRule) {
      if (!rows.includes(target) && !pendingCreates.includes(target)) pendingCreates.push(target);
      return em;
    },
    remove(target: UrlRedirectRule) {
      pendingRemoves.push(target);
      return em;
    },
    async flush() {
      if (options.flushError !== undefined) throw options.flushError;
      for (const created of pendingCreates.splice(0)) rows.push(created);
      for (const removed of pendingRemoves.splice(0)) {
        const at = rows.indexOf(removed);
        if (at >= 0) rows.splice(at, 1);
      }
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('a rule write recorded its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const eventBus = new EventBus<Record<string, EventBase>>();
  eventBus.on(URL_REDIRECTS_RULES_CHANGED_EVENT, (payload) => {
    events.push({ name: URL_REDIRECTS_RULES_CHANGED_EVENT, payload: payload as unknown as Record<string, unknown> });
  });
  const bus = new CommandBus(orm, audit, eventBus);
  return { rows, audits, events, bus, em: em as unknown as EntityManager };
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('url_redirects unit test: rule commands', fn);

describe('url_redirect.create (213 T018)', () => {
  it('stores the rule, records one entry with the full row after, and announces its channel after commit', async () => {
    const h = harness();
    const result = await asSystem(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'manual' })));
    expect(result.rule).toMatchObject({ id: RULE_1, sourcePath: '/old-page', statusCode: 301, version: 1, origin: 'manual' });
    expect(h.rows).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'url_redirect.create',
      objectType: 'url_redirect',
      objectId: RULE_1,
      stateBefore: null,
      stateAfter: {
        id: RULE_1,
        salesChannelId: CHANNEL_A,
        sourcePath: '/old-page',
        sourceDisplay: '/Old-Page',
        targetKind: 'path',
        targetPath: '/new-page',
        statusCode: 301,
        enabled: true,
        origin: 'manual',
        version: 1,
      },
    });
    expect(h.events).toHaveLength(1);
    expect(h.events[0]?.payload).toMatchObject({ salesChannelIds: [CHANNEL_A] });
  });

  it('announces null for an all-channels rule', async () => {
    const h = harness();
    await asSystem(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized({ salesChannelId: null }), origin: 'manual' })));
    expect(h.events[0]?.payload['salesChannelIds']).toBeNull();
  });

  it('refuses a natural key another rule holds, records nothing and announces nothing', async () => {
    const h = harness([stored(RULE_2)]);
    await expect(
      asSystem(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'manual' }))),
    ).rejects.toMatchObject({ statusCode: 409, code: 'URL_REDIRECT_SOURCE_TAKEN', details: { ruleId: RULE_2 } });
    expect(h.audits).toHaveLength(0);
    expect(h.events).toHaveLength(0);
  });

  it('applies the flattening rewrites in the same Command and records them', async () => {
    const h = harness([stored(RULE_2, { sourcePath: '/older', sourceDisplay: '/older', targetPath: '/old-page' })]);
    await asSystem(() =>
      h.bus.run(
        makeCreateRuleCommand({
          id: RULE_1,
          rule: normalized(),
          origin: 'manual',
          rewrites: [{ ruleId: RULE_2, expectedVersion: 1, target: { kind: 'path', path: '/new-page' }, statusCode: 301 }],
        }),
      ),
    );
    const upstream = h.rows.find((r) => r.id === RULE_2);
    expect(upstream).toMatchObject({ targetPath: '/new-page', version: 2 });
    expect(h.audits).toHaveLength(1);
    expect((h.audits[0]?.['stateAfter'] as Record<string, unknown>)['flattened']).toEqual([
      expect.objectContaining({ ruleId: RULE_2, before: expect.objectContaining({ targetPath: '/old-page' }), after: expect.objectContaining({ targetPath: '/new-page' }) }),
    ]);
  });

  it('is reversible: undo removes the created rule', async () => {
    const h = harness();
    const result = await asSystem(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'manual' })));
    const undo = await applyUndo(h.em, result.revert, ruleRevertHandlers);
    await h.em.flush();
    expect(undo.undoStatus).toBe('reverted');
    expect(h.rows).toHaveLength(0);
  });
});

describe('url_redirect.update (213 T018)', () => {
  it('writes the new values, bumps the version and records the full row before and after', async () => {
    const h = harness([stored(RULE_1, {}, 3)]);
    const result = await asSystem(() =>
      h.bus.run(makeUpdateRuleCommand({ id: RULE_1, rule: normalized({ targetPath: '/newer', statusCode: 302 }), expectedVersion: 3 })),
    );
    expect(result.rule).toMatchObject({ targetPath: '/newer', statusCode: 302, version: 4 });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'url_redirect.update',
      objectId: RULE_1,
      stateBefore: { targetPath: '/new-page', statusCode: 301, version: 3 },
      stateAfter: { targetPath: '/newer', statusCode: 302, version: 4 },
    });
    expect(h.events).toHaveLength(1);
  });

  it('announces both channels when the rule moves between them', async () => {
    const h = harness([stored(RULE_1, {}, 1)]);
    await asSystem(() => h.bus.run(makeUpdateRuleCommand({ id: RULE_1, rule: normalized({ salesChannelId: CHANNEL_B }), expectedVersion: 1 })));
    expect((h.events[0]?.payload['salesChannelIds'] as string[]).sort()).toEqual([CHANNEL_A, CHANNEL_B].sort());
  });

  it('refuses a stale expectedVersion with URL_REDIRECT_VERSION_CONFLICT and an unknown id with URL_REDIRECT_RULE_NOT_FOUND', async () => {
    const h = harness([stored(RULE_1, {}, 3)]);
    await expect(
      asSystem(() => h.bus.run(makeUpdateRuleCommand({ id: RULE_1, rule: normalized({ targetPath: '/x' }), expectedVersion: 2 }))),
    ).rejects.toMatchObject({ statusCode: 409, code: 'URL_REDIRECT_VERSION_CONFLICT' });
    await expect(
      asSystem(() => h.bus.run(makeUpdateRuleCommand({ id: RULE_2, rule: normalized(), expectedVersion: 1 }))),
    ).rejects.toMatchObject({ statusCode: 404, code: 'URL_REDIRECT_RULE_NOT_FOUND' });
    expect(h.audits).toHaveLength(0);
    expect(h.events).toHaveLength(0);
  });

  it('is reversible, and the undo refuses a rule changed since', async () => {
    const h = harness([stored(RULE_1, {}, 1)]);
    const result = await asSystem(() =>
      h.bus.run(makeUpdateRuleCommand({ id: RULE_1, rule: normalized({ targetPath: '/newer' }), expectedVersion: 1 })),
    );
    const undo = await applyUndo(h.em, result.revert, ruleRevertHandlers);
    expect(undo.undoStatus).toBe('reverted');
    expect(h.rows[0]).toMatchObject({ targetPath: '/new-page' });
    expect(h.rows[0]?.version).toBe(3);

    const again = await asSystem(() =>
      h.bus.run(makeUpdateRuleCommand({ id: RULE_1, rule: normalized({ targetPath: '/third' }), expectedVersion: 3 })),
    );
    const row = h.rows[0] as UrlRedirectRule;
    row.version = 5; // someone changed it since
    const refused = await applyUndo(h.em, again.revert, ruleRevertHandlers);
    expect(refused.conflicts).toEqual([{ recordId: RULE_1, reason: 'changed_since_operation' }]);
  });
});

describe('url_redirect.delete (213 T018)', () => {
  it('removes the rule, records the full row before, and the undo restores it', async () => {
    const h = harness([stored(RULE_1, {}, 2)]);
    const result = await asSystem(() => h.bus.run(makeDeleteRuleCommand({ id: RULE_1 })));
    expect(h.rows).toHaveLength(0);
    expect(h.audits[0]).toMatchObject({
      action: 'url_redirect.delete',
      objectId: RULE_1,
      stateBefore: { id: RULE_1, sourcePath: '/old-page', targetPath: '/new-page', version: 2 },
      stateAfter: null,
    });
    expect(h.events).toHaveLength(1);
    const undo = await applyUndo(h.em, result.revert, ruleRevertHandlers);
    await h.em.flush();
    expect(undo.undoStatus).toBe('reverted');
    expect(h.rows[0]).toMatchObject({ id: RULE_1, sourcePath: '/old-page', targetPath: '/new-page' });
  });

  it('refuses an unknown id', async () => {
    const h = harness();
    await expect(asSystem(() => h.bus.run(makeDeleteRuleCommand({ id: RULE_1 })))).rejects.toMatchObject({
      statusCode: 404,
      code: 'URL_REDIRECT_RULE_NOT_FOUND',
    });
  });
});

describe('url_redirect.bulk_update (213 T018)', () => {
  it('disables, enables and deletes by ids in one entry, announcing the affected channels once', async () => {
    const h = harness([
      stored(RULE_1, {}, 1),
      stored(RULE_2, { sourcePath: '/b', salesChannelId: CHANNEL_B }, 1),
      stored(RULE_3, { sourcePath: '/c', salesChannelId: null }, 1),
    ]);
    const disabled = await asSystem(() => h.bus.run(makeBulkUpdateRulesCommand({ ids: [RULE_1, RULE_2], action: 'disable' })));
    expect(disabled.affected).toBe(2);
    expect(h.rows.filter((r) => !r.enabled).map((r) => r.id).sort()).toEqual([RULE_1, RULE_2].sort());
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ action: 'url_redirect.bulk_update', stateAfter: { action: 'disable' } });
    expect((h.events[0]?.payload['salesChannelIds'] as string[]).sort()).toEqual([CHANNEL_A, CHANNEL_B].sort());

    await asSystem(() => h.bus.run(makeBulkUpdateRulesCommand({ ids: [RULE_3], action: 'delete' })));
    expect(h.rows.map((r) => r.id).sort()).toEqual([RULE_1, RULE_2].sort());
    expect(h.events[1]?.payload['salesChannelIds']).toBeNull();
  });

  it('records nothing and announces nothing when no id names a rule that changes', async () => {
    const h = harness([stored(RULE_1, {}, 1)]);
    const result = await asSystem(() => h.bus.run(makeBulkUpdateRulesCommand({ ids: [RULE_1], action: 'enable' })));
    expect(result.affected).toBe(0);
    expect(h.audits).toHaveLength(0);
    expect(h.events).toHaveLength(0);
  });

  it('is reversible per rule', async () => {
    const h = harness([stored(RULE_1, {}, 1), stored(RULE_2, { sourcePath: '/b' }, 1)]);
    const result = await asSystem(() => h.bus.run(makeBulkUpdateRulesCommand({ ids: [RULE_1, RULE_2], action: 'delete' })));
    expect(h.rows).toHaveLength(0);
    const undo = await applyUndo(h.em, result.revert, ruleRevertHandlers);
    await h.em.flush();
    expect(undo.reverted.sort()).toEqual([RULE_1, RULE_2].sort());
    expect(h.rows).toHaveLength(2);
  });
});

describe('review fixes on the rule Commands (#2706)', () => {
  it('refuses a flattening rewrite whose upstream rule moved since it was read (item 6)', async () => {
    const h = harness([stored(RULE_2, { sourcePath: '/older', sourceDisplay: '/older', targetPath: '/old-page' }, 3)]);
    await expect(
      asSystem(() =>
        h.bus.run(
          makeCreateRuleCommand({
            id: RULE_1,
            rule: normalized(),
            origin: 'manual',
            rewrites: [{ ruleId: RULE_2, expectedVersion: 2, target: { kind: 'path', path: '/new-page' }, statusCode: 301 }],
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: RULE_2, version: 3 } });
    expect(h.rows.find((r) => r.id === RULE_2)).toMatchObject({ targetPath: '/old-page', version: 3 });
    expect(h.audits).toHaveLength(0);
  });

  it('writes the flattened keep-the-rest flag onto the upstream rule (item 4)', async () => {
    const h = harness([stored(RULE_2, { matchType: 'prefix', sourcePath: '/older', sourceDisplay: '/older', targetPath: '/old-page', keepRemainder: false })]);
    await asSystem(() =>
      h.bus.run(
        makeCreateRuleCommand({
          id: RULE_1,
          rule: normalized(),
          origin: 'manual',
          rewrites: [{ ruleId: RULE_2, expectedVersion: 1, target: { kind: 'path', path: '/new-page', keepRemainder: true }, statusCode: 301 }],
        }),
      ),
    );
    expect(h.rows.find((r) => r.id === RULE_2)).toMatchObject({ targetPath: '/new-page', keepRemainder: true });
  });

  it('runs the guard on the Command\'s own transaction before writing, and a refusal there writes nothing (lock and re-check)', async () => {
    const h = harness([stored(RULE_2, { sourcePath: '/b', sourceDisplay: '/b' })]);
    const seen: unknown[] = [];
    const refusal = Object.assign(new Error('loop'), { statusCode: 409, code: 'URL_REDIRECT_LOOP' });
    const guard = async (em: EntityManager) => {
      seen.push(em);
      throw refusal;
    };
    await expect(asSystem(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'manual', guard })))).rejects.toBe(refusal);
    await expect(
      asSystem(() => h.bus.run(makeUpdateRuleCommand({ id: RULE_2, rule: normalized({ sourcePath: '/b2' }), expectedVersion: 1, guard }))),
    ).rejects.toBe(refusal);
    await expect(asSystem(() => h.bus.run(makeBulkUpdateRulesCommand({ ids: [RULE_2], action: 'disable', guard })))).rejects.toBe(refusal);
    await expect(asSystem(() => h.bus.run(makeBulkUpdateRulesCommand({ ids: [RULE_2], action: 'delete', guard })))).rejects.toBe(refusal);
    // Review N1: a delete may expose a loop, so it re-checks under the lock too.
    await expect(asSystem(() => h.bus.run(makeDeleteRuleCommand({ id: RULE_2, guard })))).rejects.toBe(refusal);
    expect(seen).toEqual([h.em, h.em, h.em, h.em, h.em]);
    expect(h.events).toHaveLength(0);
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ sourcePath: '/b', enabled: true, version: 1 });
    expect(h.audits).toHaveLength(0);
  });

  it('answers a concurrent duplicate natural key as URL_REDIRECT_SOURCE_TAKEN, not a version conflict (nit)', async () => {
    const duplicate = new UniqueConstraintViolationException(
      Object.assign(new Error('duplicate key value violates unique constraint "url_redirect_rules_natural_key_hash_unique"'), {
        constraint: 'url_redirect_rules_natural_key_hash_unique',
      }),
    );
    const h = harness([], { flushError: duplicate });
    await expect(
      asSystem(() => h.bus.run(makeCreateRuleCommand({ id: RULE_1, rule: normalized(), origin: 'manual' }))),
    ).rejects.toMatchObject({ statusCode: 409, code: 'URL_REDIRECT_SOURCE_TAKEN' });
  });

  it('restores a deleted rule with its creation time and hit count (nit)', async () => {
    const row = stored(RULE_1);
    row.createdAt = new Date('2025-01-02T03:04:05Z');
    row.hitCount = '42';
    row.lastHitAt = new Date('2026-11-30T00:00:00Z');
    const h = harness([row]);
    const result = await asSystem(() => h.bus.run(makeDeleteRuleCommand({ id: RULE_1 })));
    await applyUndo(h.em, result.revert, ruleRevertHandlers);
    await h.em.flush();
    expect(h.rows[0]).toMatchObject({
      id: RULE_1,
      createdAt: new Date('2025-01-02T03:04:05Z'),
      hitCount: '42',
      lastHitAt: new Date('2026-11-30T00:00:00Z'),
    });
  });

  it('refuses to restore a deleted rule whose natural key another rule has taken since (nit)', async () => {
    const h = harness([stored(RULE_1)]);
    const result = await asSystem(() => h.bus.run(makeDeleteRuleCommand({ id: RULE_1 })));
    h.rows.push(stored(RULE_3));
    const undo = await applyUndo(h.em, result.revert, ruleRevertHandlers);
    await h.em.flush();
    expect(undo.conflicts).toEqual([{ recordId: RULE_1, reason: 'changed_since_operation' }]);
    expect(h.rows.map((r) => r.id)).toEqual([RULE_3]);
  });
});
