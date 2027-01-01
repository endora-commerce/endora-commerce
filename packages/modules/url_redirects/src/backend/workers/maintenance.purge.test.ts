import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { CompiledEntityAddresses, UrlAddressSource } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makePurgeAutomaticCommand, type AutomaticStore, type PurgeAutomaticInput } from '../commands/automatic.commands.js';
import type { AddressSourceEntry } from '../services/address-source-registry.js';
import { compileChannel, type CompilerRule } from '../services/compiler.js';
import { MAINTENANCE_DAILY_TASKS, runAutomaticPurge, runMaintenance } from './maintenance.worker.js';

/**
 * `specs/213-url-redirects/` T087 (US4 scenarios 5 and 10; FR-025; research R-8; review 8c, N1) —
 * `url_redirect.automatic.purge`, run by the daily maintenance: automatic rules and known rows of
 * the entities a **present** source reports `missing` go, one Command per batch; manual rules stay
 * and the compile flags them `target_missing`; while `cms` is off nothing of a CMS page is purged
 * (absent means unknown), and nothing was lost once it is back. A purge that takes away the match
 * hiding a loop is not refused: the next compile drops the loop's members with their warning
 * (research R-12 amendment N1 — a write no operator makes).
 */

const A = '21300000-0000-4000-8000-0000000087a1';
const GONE = '21300000-0000-4000-8000-000000008701';
const KEPT = '21300000-0000-4000-8000-000000008702';

let seq = 0;
function rule(id: string, source: string, overrides: Partial<CompilerRule> = {}): CompilerRule {
  seq += 1;
  return {
    id,
    salesChannelId: A,
    languageCode: null,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceQuery: null,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    targetKind: 'path',
    targetPath: '/somewhere',
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    origin: 'manual',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
    ...overrides,
  };
}

const automatic = (id: string, source: string, entityId: string): CompilerRule =>
  rule(id, source, {
    languageCode: 'en-US',
    applies: 'if_not_found',
    statusCode: 308,
    targetKind: 'entity',
    targetPath: null,
    targetEntityType: 'cms_page',
    targetEntityId: entityId,
    origin: 'automatic',
  });

function source(deleted: Set<string>, asked: string[][]): UrlAddressSource {
  return {
    entityType: 'cms_page',
    changeEvents: [],
    tracksMoves: true,
    compileAddresses: async (_channel, ids) => {
      const out = new Map<string, CompiledEntityAddresses>();
      for (const id of ids) if (!deleted.has(id)) out.set(id, { visibility: 'public', paths: new Map([['en-US', `/now-${id.slice(-4)}`]]) });
      return out;
    },
    visibleAddress: async () => null,
    classifyPaths: async () => new Map(),
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async (ids) => {
      asked.push([...ids]);
      return new Set(ids.filter((id) => deleted.has(id)));
    },
    formerAddresses: async () => ({ items: [], next: null }),
    addressesOf: async () => [],
    listAddresses: async () => ({ items: [], next: null }),
  };
}

function harness() {
  const rules: CompilerRule[] = [];
  const known = new Map<string, string>([
    [`cms_page ${GONE} ${A} en-US`, '/gone-page'],
    [`cms_page ${KEPT} ${A} en-US`, '/kept-page'],
  ]);
  const deleted = new Set<string>([GONE]);
  const asked: string[][] = [];
  let cmsPresent = true;
  const entry: AddressSourceEntry = { source: source(deleted, asked), contributorModuleId: 'cms' };
  const locks: string[] = [];
  const store: Pick<AutomaticStore, 'lockRules' | 'removeAutomatic' | 'forgetKnown'> = {
    async lockRules() {
      locks.push('rules');
    },
    async removeAutomatic(entityType, entityIds) {
      const ids = new Set(entityIds);
      const gone = rules.filter((r) => r.origin === 'automatic' && r.targetEntityType === entityType && ids.has(r.targetEntityId ?? ''));
      for (const r of gone) rules.splice(rules.indexOf(r), 1);
      return { removed: gone.length, salesChannelIds: [...new Set(gone.map((r) => r.salesChannelId ?? ''))] };
    },
    async forgetKnown(entityType, entityIds) {
      let n = 0;
      for (const key of [...known.keys()]) {
        const [type, id] = key.split(' ');
        if (type === entityType && entityIds.includes(id ?? '')) {
          known.delete(key);
          n += 1;
        }
      }
      return n;
    },
  };
  const em = {
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
    async flush() {},
  };
  const audits: Array<Record<string, unknown>> = [];
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('the purge wrote its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const events: unknown[] = [];
  const eventBus = new EventBus<Record<string, EventBase>>();
  eventBus.on('url_redirects.rules.changed.v1', (payload) => {
    events.push(payload);
  });
  const bus = new CommandBus({ em: { fork: () => em } } as unknown as MikroORM, audit, eventBus);
  const purge = () =>
    runAutomaticPurge({
      registry: { list: () => (cmsPresent ? [entry] : []) },
      trackedIds: async (entityType, after, limit) => {
        const ids = new Set<string>();
        for (const key of known.keys()) if (key.startsWith(`${entityType} `)) ids.add(key.split(' ')[1]!);
        for (const r of rules) if (r.origin === 'automatic' && r.targetEntityType === entityType) ids.add(r.targetEntityId!);
        return [...ids].sort().filter((id) => after === null || id > after).slice(0, limit);
      },
      purge: (input: PurgeAutomaticInput) =>
        withSystemScope('url_redirects unit test: purge', () => bus.run(makePurgeAutomaticCommand({ ...input, store: () => store as AutomaticStore }))),
    });
  const compile = () =>
    compileChannel({
      channel: { id: A, active: true, anonymousAccess: true, defaultLanguage: 'en-US', prefixDefaultLanguage: false, languages: ['en-US'], caseSensitive: false, notFoundLog: false },
      rules,
      allowedHosts: [],
      ownHosts: [],
      sources: { list: () => (cmsPresent ? [entry] : []), lookup: (type) => (cmsPresent && type === 'cms_page' ? entry : null) },
      previous: null,
    });
  return {
    rules,
    known,
    asked,
    audits,
    events,
    locks,
    purge,
    compile,
    setCms: (present: boolean) => {
      cmsPresent = present;
    },
  };
}

describe('url_redirect.automatic.purge (213 T087)', () => {
  it('removes the automatic rules and known rows of a missing entity, in one audited Command, and keeps the rest', async () => {
    const h = harness();
    h.rules.push(automatic('auto-gone-1', '/gone-1', GONE), automatic('auto-gone-2', '/gone-2', GONE), automatic('auto-kept', '/kept-1', KEPT));
    const report = await h.purge();
    expect(report).toMatchObject({ commands: 1, entities: 1 });
    expect(h.rules.map((r) => r.id)).toEqual(['auto-kept']);
    expect([...h.known.keys()]).toEqual([`cms_page ${KEPT} ${A} en-US`]);
    expect(h.asked).toEqual([[GONE, KEPT]]);
    expect(h.locks).toEqual(['rules']);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'url_redirect.automatic.purge',
      objectType: 'url_redirect_automatic',
      stateAfter: { source: 'address_purge', entityType: 'cms_page', entityIds: [GONE], removedRules: 2, removedKnown: 1 },
    });
    expect(h.events).toEqual([expect.objectContaining({ salesChannelIds: [A] })]);
  });

  it('keeps a manual rule to a missing entity, which the compile flags target_missing', async () => {
    const h = harness();
    h.rules.push(rule('manual', '/promo', { targetKind: 'entity', targetPath: null, targetEntityType: 'cms_page', targetEntityId: GONE }));
    await h.purge();
    expect(h.rules.map((r) => r.id)).toEqual(['manual']);
    expect((await h.compile()).warnings).toContainEqual({ ruleId: 'manual', code: 'target_missing' });
  });

  it('writes nothing and records nothing when no entity is missing', async () => {
    const h = harness();
    h.known.delete(`cms_page ${GONE} ${A} en-US`);
    h.rules.push(automatic('auto-kept', '/kept-1', KEPT));
    expect(await h.purge()).toMatchObject({ commands: 0 });
    expect(h.audits).toEqual([]);
    expect(h.rules).toHaveLength(1);
  });

  it('purges nothing of a CMS page and asks nothing while cms is off, and nothing was lost once it is back (review 8c)', async () => {
    const h = harness();
    h.rules.push(automatic('auto-gone', '/gone-1', GONE), automatic('auto-kept', '/kept-1', KEPT));
    h.setCms(false);
    expect(await h.purge()).toMatchObject({ commands: 0, entities: 0 });
    expect(h.asked).toEqual([]);
    expect(h.rules.map((r) => r.id)).toEqual(['auto-gone', 'auto-kept']);
    expect(h.known.size).toBe(2);
    h.setCms(true);
    expect(h.rules).toHaveLength(2);
    expect(h.known.size).toBe(2);
    // Back on, the deletion it could not see before is answered now.
    await h.purge();
    expect(h.rules.map((r) => r.id)).toEqual(['auto-kept']);
  });

  it('is not refused when it takes away the match that hid a loop: the next compile leaves one of its rules out with its warning (review N1)', async () => {
    const h = harness();
    // X exact /a → /b and Y prefix /b → /a, kept apart while the automatic rule answers /b.
    h.rules.push(rule('x', '/a', { targetPath: '/b' }), rule('y', '/b', { matchType: 'prefix', targetPath: '/a' }), automatic('c', '/b', GONE));
    await h.purge();
    expect(h.rules.map((r) => r.id)).toEqual(['x', 'y']);
    const codes = (await h.compile()).warnings.filter((w) => w.code === 'dropped_loop').map((w) => w.ruleId).sort();
    expect(codes).toEqual(['x']);
  });
});

describe('url_redirects.maintenance — the daily run (213 T087, T125)', () => {
  it('runs the automatic purge as one of its daily tasks, each task on its own', async () => {
    expect(MAINTENANCE_DAILY_TASKS).toContain('automatic_purge');
    const ran: string[] = [];
    const failures: string[] = [];
    await runMaintenance(
      {
        automatic_purge: async () => {
          ran.push('automatic_purge');
          throw new Error('one task failed');
        },
      },
      { error: (_obj, msg) => failures.push(msg) },
    ).catch(() => undefined);
    expect(ran).toEqual(['automatic_purge']);
    expect(failures).toHaveLength(1);
  });
});
