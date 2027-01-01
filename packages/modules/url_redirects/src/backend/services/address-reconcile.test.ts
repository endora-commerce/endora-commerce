import { describe, expect, it, vi } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import {
  addressClassKey,
  channelUrlLanguageAliases,
  channelUrlLanguages,
  matchRedirect,
  type CompiledEntityAddresses,
  type TrackedAddress,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  makeRecordAutomaticCommand,
  type AutomaticRuleHolder,
  type AutomaticStore,
  type NewAutomaticRule,
  type RecordAutomaticInput,
} from '../commands/automatic.commands.js';
import { refusalError } from './issues.js';
import type { AddressSourceEntry } from './address-source-registry.js';
import {
  AddressReconcileService,
  PENDING_ALL,
  ReconcileBaselineTracker,
  RedisReconcileState,
  knownKey,
  pendingChannel,
  type KnownAddressStore,
  type ReconcileState,
} from './address-reconcile.js';
import { compileChannel, type CompilerRule } from './compiler.js';
import { checkRuleGraph, memoryGraphStore, type GraphRule } from './graph-check.js';

/**
 * `specs/213-url-redirects/` T086 (US4; research R-8; review B3, 8a, S5) — the reconcile over a
 * fake address-source registry: the known addresses, one `url_redirect.automatic.record` Command
 * per page of moves on the real Command Bus (a recording audit port), the rule cap and its
 * `automatic_overflow`, manual rules left alone (FR-024), the automatic switch, `a → b → c` and
 * `a → b → a`, baseline mode, an absent owner, and a page deferred by a change in bulk.
 *
 * The Command's store and the known-address store are in memory here; their SQL is exercised by
 * `backend/test/integration/url_redirects/automatic.test.ts` and `automatic-durability.test.ts`.
 */

const A = '21300000-0000-4000-8000-0000000086a1';
const B = '21300000-0000-4000-8000-0000000086b1';
const TYPE = 'cms_page';
const E1 = '21300000-0000-4000-8000-000000008601';
const E2 = '21300000-0000-4000-8000-000000008602';
const E3 = '21300000-0000-4000-8000-000000008603';

interface StoredRule extends NewAutomaticRule {
  origin: 'manual' | 'import' | 'automatic' | 'not_found_log';
  version: number;
}

/** The module's tables, as far as the reconcile reads and writes them. */
interface Db {
  rules: StoredRule[];
  known: Map<string, string>;
  overflow: Map<string, number>;
}

const dbKey = (entityType: string, a: { entityId: string; salesChannelId: string; languageCode: string }) => `${entityType}\n${knownKey(a)}`;

function memoryKnown(db: Db): KnownAddressStore {
  return {
    async read(entityType, entityIds) {
      const ids = new Set(entityIds);
      const out = new Map<string, string>();
      for (const [key, path] of db.known) {
        const [type, entityId, channel, language] = key.split('\n') as [string, string, string, string];
        if (type === entityType && ids.has(entityId)) out.set(knownKey({ entityId, salesChannelId: channel, languageCode: language }), path);
      }
      return out;
    },
    async observe(rows) {
      for (const row of rows) db.known.set(dbKey(row.entityType, row), row.logicalPath);
    },
  };
}

function memoryStore(db: Db, locks: string[]): AutomaticStore {
  return {
    async lockEntityType(entityType) {
      locks.push(`type:${entityType}`);
    },
    async lockNaturalKeys(keys) {
      locks.push(`keys:${keys.length}`);
    },
    async lockRules() {
      locks.push('rules');
    },
    known: (entityType, entityIds) => memoryKnown(db).read(entityType, entityIds),
    async rulesAt(keys) {
      // As the SQL store: every exact rule at the folded source, whatever its language.
      const wanted = new Set(keys.map((k) => k.sourcePathFolded));
      const channels = new Set(keys.map((k) => k.salesChannelId));
      return db.rules
        .filter((r) => r.matchType === 'exact' && wanted.has(r.sourcePathFolded))
        .filter((r) => r.salesChannelId === null || channels.has(r.salesChannelId))
        .map(
          (r): AutomaticRuleHolder => ({
            id: r.id,
            salesChannelId: r.salesChannelId,
            languageCode: r.languageCode,
            sourcePathFolded: r.sourcePathFolded,
            origin: r.origin,
            targetEntityType: r.targetEntityType,
            targetEntityId: r.targetEntityId,
          }),
        );
    },
    async countRules(channelIds) {
      return new Map(channelIds.map((id) => [id, db.rules.filter((r) => r.salesChannelId === id || r.salesChannelId === null).length]));
    },
    async createRules(rows) {
      for (const row of rows) db.rules.push({ ...row, origin: 'automatic', version: 1 });
    },
    async repoint(ruleId, target) {
      const rule = db.rules.find((r) => r.id === ruleId)!;
      rule.targetEntityType = target.entityType;
      rule.targetEntityId = target.entityId;
      rule.version += 1;
    },
    observe: (rows) => memoryKnown(db).observe(rows),
    async setOverflow(channelId, count) {
      if (count === null) db.overflow.delete(channelId);
      else db.overflow.set(channelId, count);
    },
    async removeAutomatic() {
      return { removed: 0, salesChannelIds: [] };
    },
    async forgetKnown() {
      return 0;
    },
  };
}

function memoryState(): ReconcileState & { pending: Map<string, Set<string>>; baseline: Set<string> } {
  const pending = new Map<string, Set<string>>();
  const baseline = new Set<string>();
  return {
    pending,
    baseline,
    async addPending(entityType, ids) {
      const set = pending.get(entityType) ?? new Set<string>();
      for (const id of ids) set.add(id);
      pending.set(entityType, set);
    },
    async popPending(entityType, count) {
      const set = pending.get(entityType) ?? new Set<string>();
      const out = [...set].slice(0, count);
      for (const id of out) set.delete(id);
      return out;
    },
    async markBaseline(types) {
      for (const type of types) baseline.add(type);
    },
    needsBaseline: async (type) => baseline.has(type),
    async clearBaseline(type) {
      baseline.delete(type);
    },
  };
}

/** The entities' current addresses, as the owner would answer them. */
type Current = Map<string, TrackedAddress[]>;

const address = (entityId: string, path: string, channel = A, language = 'en-US'): TrackedAddress => ({
  entityType: TYPE,
  entityId,
  salesChannelId: channel,
  languageCode: language,
  logicalPath: path,
});

function trackingSource(current: Current, calls: string[] = []): UrlAddressSource {
  const all = () => [...current.values()].flat().sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
  return {
    entityType: TYPE,
    changeEvents: ['cms.content_changed.v1'],
    tracksMoves: true,
    compileAddresses: async (channelId, ids) => {
      const out = new Map<string, CompiledEntityAddresses>();
      for (const id of ids) {
        const paths = (current.get(id) ?? []).filter((a) => a.salesChannelId === channelId);
        if (paths.length > 0) out.set(id, { visibility: 'public', paths: new Map(paths.map((a) => [a.languageCode, a.logicalPath])) });
      }
      return out;
    },
    visibleAddress: async () => null,
    classifyPaths: async (channelId, items) => {
      const live = new Set(all().filter((a) => a.salesChannelId === channelId).map((a) => addressClassKey(a.languageCode, a.logicalPath)));
      return new Map(items.filter((i) => live.has(addressClassKey(i.languageCode, i.logicalPath))).map((i) => [addressClassKey(i.languageCode, i.logicalPath), 'live' as const]));
    },
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async () => new Set(),
    formerAddresses: async () => ({ items: [], next: null }),
    addressesOf: async (ids, options) => {
      calls.push(`addressesOf:${ids.join(',')}:${options.includeDependents}`);
      return ids.flatMap((id) => current.get(id) ?? []);
    },
    listAddresses: async (channelId, cursor, limit) => {
      calls.push(`listAddresses:${channelId}`);
      const items = all().filter((a) => a.salesChannelId === channelId && (cursor === null || a.entityId > cursor));
      const page = items.slice(0, limit);
      return { items: page, next: items.length > limit ? page[page.length - 1]!.entityId : null };
    },
  };
}

interface HarnessOptions {
  readonly ownerPresent?: () => boolean;
  readonly automatic?: (channelId: string) => boolean;
  readonly ruleCap?: number;
  /** Whether channel A's default language carries its prefix; B's never does. */
  readonly prefixDefaultLanguage?: boolean;
  readonly record?: (input: RecordAutomaticInput, run: (input: RecordAutomaticInput) => Promise<unknown>) => Promise<unknown>;
}

function harness(options: HarnessOptions = {}) {
  const db: Db = { rules: [], known: new Map(), overflow: new Map() };
  const locks: string[] = [];
  const current: Current = new Map();
  const calls: string[] = [];
  const source = trackingSource(current, calls);
  const entry: AddressSourceEntry = { source, contributorModuleId: 'cms' };
  const em = {
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
    async flush() {},
    async execute() {
      return [];
    },
  };
  const audits: Array<Record<string, unknown>> = [];
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('the record wrote its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const events: unknown[] = [];
  const eventBus = new EventBus<Record<string, EventBase>>();
  eventBus.on('url_redirects.rules.changed.v1', (payload) => {
    events.push(payload);
  });
  const bus = new CommandBus({ em: { fork: () => em } } as unknown as MikroORM, audit, eventBus);
  const state = memoryState();
  const retries: string[] = [];
  const run = (input: RecordAutomaticInput) =>
    withSystemScope('url_redirects unit test: reconcile', () => bus.run(makeRecordAutomaticCommand({ ...input, store: () => memoryStore(db, locks) })));
  const service = new AddressReconcileService({
    registry: { list: () => ((options.ownerPresent ?? (() => true))() ? [entry] : []) },
    channels: async () => [
      { id: A, active: true, defaultLanguage: 'en-US', prefixDefaultLanguage: options.prefixDefaultLanguage ?? false, languages: ['en-US', 'pl-PL'] },
      { id: B, active: true, defaultLanguage: 'en-US', prefixDefaultLanguage: false, languages: ['en-US'] },
    ],
    automaticEnabled: async (ids) => new Map(ids.map((id) => [id, (options.automatic ?? (() => true))(id)])),
    known: memoryKnown(db),
    record: (input) => (options.record ? options.record(input, run) : run(input)) as never,
    state,
    retry: async (entityType) => {
      retries.push(entityType);
    },
    ...(options.ruleCap === undefined ? {} : { ruleCap: options.ruleCap }),
    log: { warn: () => undefined },
  });
  const move = (entityId: string, ...addresses: TrackedAddress[]) => current.set(entityId, addresses);
  const automaticRules = () => db.rules.filter((r) => r.origin === 'automatic');
  const recorded = () => audits.filter((a) => a['action'] === 'url_redirect.automatic.record');
  return { db, locks, current, calls, source, service, state, audits, events, retries, move, automaticRules, recorded };
}

function manualRule(id: string, source: string, channel: string | null, language: string | null): StoredRule {
  return {
    id,
    salesChannelId: channel,
    languageCode: language,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceDisplay: source,
    statusCode: 301,
    applies: 'always',
    targetKind: 'path',
    targetEntityType: null,
    targetEntityId: null,
    naturalKeyHash: `manual-${id}`,
    origin: 'manual',
    version: 1,
  } as StoredRule;
}

describe('address reconcile — the comparison (213 T086, research R-8)', () => {
  it('records a first observation as a known row and creates no rule', async () => {
    const h = harness();
    h.move(E1, address(E1, '/about'), address(E1, '/o-nas', A, 'pl-PL'));
    await h.service.periodic();
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/about')))).toBe('/about');
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/o-nas', A, 'pl-PL')))).toBe('/o-nas');
    expect(h.db.rules).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it('records the moves of one page with one Command and one audit entry, per move an exact, language-scoped, only-when-not-found 308 entity rule', async () => {
    const h = harness();
    h.move(E1, address(E1, '/about'), address(E1, '/about', B));
    h.move(E2, address(E2, '/team', A, 'pl-PL'));
    await h.service.periodic();
    h.move(E1, address(E1, '/about-us'), address(E1, '/about-us', B));
    h.move(E2, address(E2, '/zespol', A, 'pl-PL'));
    await h.service.periodic();

    expect(h.automaticRules().map((r) => [r.salesChannelId, r.languageCode, r.sourcePath, r.targetEntityId]).sort()).toEqual(
      [
        [A, 'en-US', '/about', E1],
        [A, 'pl-PL', '/team', E2],
        [B, 'en-US', '/about', E1],
      ].sort(),
    );
    for (const rule of h.automaticRules()) {
      expect(rule).toMatchObject({ matchType: 'exact', applies: 'if_not_found', statusCode: 308, targetKind: 'entity', targetEntityType: TYPE });
    }
    // One Command per channel's pages: channel A's page and channel B's page.
    expect(h.recorded()).toHaveLength(2);
    expect(h.recorded()[0]).toMatchObject({
      objectType: 'url_redirect_automatic',
      actorAdminUserId: null,
      stateBefore: null,
      stateAfter: { source: 'address_reconcile', entityType: TYPE, created: 2, repointed: 0, skipped: 0, overflow: 0, entityIds: [E1, E2] },
    });
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/about-us');
    expect(h.db.known.get(dbKey(TYPE, address(E2, '/x', A, 'pl-PL')))).toBe('/zespol');
    // The natural keys, then the rules' lock, after the entity type's (research R-22 §3 step 1).
    expect(h.locks.slice(0, 3)).toEqual([`type:${TYPE}`, 'keys:2', 'rules']);
    expect(h.events).toEqual([expect.objectContaining({ salesChannelIds: [A] }), expect.objectContaining({ salesChannelIds: [B] })]);
  });

  it('writes one audit entry for a page of 1 000 moves, not 1 000 (S5)', async () => {
    const h = harness();
    const ids = Array.from({ length: 1_000 }, (_, i) => `21300000-0000-4000-8000-${String(100_000 + i).padStart(12, '0')}`);
    for (const id of ids) h.move(id, address(id, `/before-${id}`));
    await h.service.periodic();
    for (const id of ids) h.move(id, address(id, `/after-${id}`));
    await h.service.periodic();
    expect(h.automaticRules()).toHaveLength(1_000);
    expect(h.recorded()).toHaveLength(1);
    expect(h.recorded()[0]!['stateAfter']).toMatchObject({ created: 1_000 });
    expect(h.locks).toContain('keys:1000');
  });

  it('keeps the known row of an entity that drops out and records its move from the last known address when it comes back', async () => {
    const h = harness();
    h.move(E1, address(E1, '/first'));
    await h.service.periodic();
    h.current.delete(E1);
    await h.service.periodic();
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/first');
    expect(h.db.rules).toEqual([]);
    h.move(E1, address(E1, '/second'));
    await h.service.periodic();
    expect(h.automaticRules().map((r) => [r.sourcePath, r.targetEntityId])).toEqual([['/first', E1]]);
  });
});

describe('address reconcile — the rule cap (213 T086, S5)', () => {
  it('records the moves it has room for, leaves the rest unchanged with automatic_overflow, and records them once there is room', async () => {
    const h = harness({ ruleCap: 5 });
    h.db.rules.push(manualRule('m1', '/m1', A, null), manualRule('m2', '/m2', A, null), manualRule('all', '/all', null, null));
    for (const [id, n] of [[E1, 1], [E2, 2], [E3, 3]] as const) h.move(id, address(id, `/old-${n}`));
    const E4 = '21300000-0000-4000-8000-000000008604';
    h.move(E4, address(E4, '/old-4'));
    await h.service.periodic();
    for (const [id, n] of [[E1, 1], [E2, 2], [E3, 3], [E4, 4]] as const) h.move(id, address(id, `/new-${n}`));
    await h.service.periodic();

    expect(h.automaticRules().map((r) => r.sourcePath).sort()).toEqual(['/old-1', '/old-2']);
    expect(h.db.overflow.get(A)).toBe(2);
    expect(h.db.known.get(dbKey(TYPE, address(E3, '/x')))).toBe('/old-3');
    expect(h.db.known.get(dbKey(TYPE, address(E4, '/x')))).toBe('/old-4');
    expect(h.recorded()[0]!['stateAfter']).toMatchObject({ created: 2, overflow: 2 });

    h.db.rules = h.db.rules.filter((r) => r.id !== 'm1' && r.id !== 'm2');
    await h.service.periodic();
    expect(h.automaticRules().map((r) => r.sourcePath).sort()).toEqual(['/old-1', '/old-2', '/old-3', '/old-4']);
    expect(h.db.overflow.has(A)).toBe(false);
    expect(h.db.known.get(dbKey(TYPE, address(E4, '/x')))).toBe('/new-4');
  });
});

describe('address reconcile — rules already at the source (213 T086, FR-024)', () => {
  it('creates no rule over a manual rule at the same source, on the channel or for all channels', async () => {
    const h = harness();
    h.db.rules.push(manualRule('chan', '/kept', A, 'en-US'), manualRule('all', '/Kept-All', null, 'en-US'));
    h.move(E1, address(E1, '/kept'));
    h.move(E2, address(E2, '/kept-all'));
    await h.service.periodic();
    h.move(E1, address(E1, '/moved-1'));
    h.move(E2, address(E2, '/moved-2'));
    await h.service.periodic();
    expect(h.automaticRules()).toEqual([]);
    expect(h.db.rules.find((r) => r.id === 'chan')).toMatchObject({ targetKind: 'path', version: 1 });
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/moved-1');
    // Nothing was written to a rule: no audit entry.
    expect(h.recorded()).toEqual([]);
  });

  it('sees a manual rule at the other spelling of an accented former address (issue #3147)', async () => {
    const h = harness();
    h.db.rules.push({ ...manualRule('chan', '/caf%C3%A9', A, 'en-US'), sourcePathFolded: '/caf%C3%A9' });
    h.move(E1, address(E1, '/cafe\u0301'));
    h.move(E2, address(E2, '/ko\u0301'));
    await h.service.periodic();
    h.move(E1, address(E1, '/moved-1'));
    h.move(E2, address(E2, '/moved-2'));
    await h.service.periodic();
    expect(h.automaticRules().map((r) => [r.sourcePath, r.targetEntityId])).toEqual([['/k%C3%B3', E2]]);
  });

  // Review of #2769: where the move's language has no prefix on its channel, the automatic rule's
  // browser address is its source as written, so a language-less manual rule there holds it too.
  it('creates no rule over a language-less manual rule for all channels at the former address of an unprefixed language', async () => {
    const h = harness();
    h.db.rules.push(manualRule('raw-all', '/Old', null, null));
    h.move(E1, address(E1, '/old'));
    await h.service.periodic();
    h.move(E1, address(E1, '/new'));
    await h.service.periodic();
    expect(h.automaticRules()).toEqual([]);
    expect(h.db.rules.find((r) => r.id === 'raw-all')).toMatchObject({ targetKind: 'path', version: 1 });
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/new');
    expect(h.recorded()).toEqual([]);
  });

  it('creates no rule over a language-less manual rule on the channel at the former address of an unprefixed language', async () => {
    const h = harness();
    h.db.rules.push(manualRule('raw-chan', '/old', A, null));
    h.move(E1, address(E1, '/old'));
    await h.service.periodic();
    h.move(E1, address(E1, '/new'));
    await h.service.periodic();
    expect(h.automaticRules()).toEqual([]);
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/new');
    expect(h.recorded()).toEqual([]);
  });

  it('creates the rule beside a language-less manual rule when the language is prefixed on the channel: the two are different addresses', async () => {
    for (const [prefixDefaultLanguage, language] of [[true, 'en-US'], [false, 'pl-PL']] as const) {
      const h = harness({ prefixDefaultLanguage });
      h.db.rules.push(manualRule('raw-all', '/old', null, null), manualRule('raw-chan', '/old', A, null));
      h.move(E1, address(E1, '/old', A, language));
      await h.service.periodic();
      h.move(E1, address(E1, '/new', A, language));
      await h.service.periodic();
      expect(h.automaticRules()).toEqual([
        expect.objectContaining({ salesChannelId: A, languageCode: language, sourcePath: '/old', targetEntityId: E1 }),
      ]);
      expect(h.db.known.get(dbKey(TYPE, address(E1, '/x', A, language)))).toBe('/new');
    }
  });

  it('creates no rule over a language-less manual rule for all channels at the prefixed former address of a prefixed language', async () => {
    const h = harness();
    h.db.rules.push(manualRule('raw-pl', '/PL/Old', null, null));
    h.move(E1, address(E1, '/old', A, 'pl-PL'));
    await h.service.periodic();
    h.move(E1, address(E1, '/new', A, 'pl-PL'));
    await h.service.periodic();
    expect(h.automaticRules()).toEqual([]);
    expect(h.db.rules.find((r) => r.id === 'raw-pl')).toMatchObject({ targetKind: 'path', version: 1 });
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x', A, 'pl-PL')))).toBe('/new');
    expect(h.recorded()).toEqual([]);
  });

  it('creates no rule over a language-less manual rule on the channel at the prefixed former address of a prefixed language', async () => {
    for (const [prefixDefaultLanguage, language, raw] of [[false, 'pl-PL', '/pl/old'], [true, 'en-US', '/en/old']] as const) {
      const h = harness({ prefixDefaultLanguage });
      h.db.rules.push(manualRule('raw-chan', raw, A, null));
      h.move(E1, address(E1, '/old', A, language));
      await h.service.periodic();
      h.move(E1, address(E1, '/new', A, language));
      await h.service.periodic();
      expect(h.automaticRules()).toEqual([]);
      expect(h.db.known.get(dbKey(TYPE, address(E1, '/x', A, language)))).toBe('/new');
      expect(h.recorded()).toEqual([]);
    }
  });

  it('counts a move in a language its channel does not list as held: no automatic rule, the known row written', async () => {
    const h = harness();
    h.move(E1, address(E1, '/old', A, 'de-DE'));
    await h.service.periodic();
    h.move(E1, address(E1, '/new', A, 'de-DE'));
    await h.service.periodic();
    expect(h.automaticRules()).toEqual([]);
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x', A, 'de-DE')))).toBe('/new');
    expect(h.recorded()).toEqual([]);
  });

  it('re-points an automatic rule at the same source to the entity that left it, and a repeated reconcile creates nothing more', async () => {
    const h = harness();
    h.move(E1, address(E1, '/shared'));
    await h.service.periodic();
    h.move(E1, address(E1, '/e1-new'));
    h.move(E2, address(E2, '/shared'));
    await h.service.periodic();
    h.move(E2, address(E2, '/e2-new'));
    await h.service.periodic();
    expect(h.automaticRules().map((r) => [r.sourcePath, r.targetEntityId, r.version])).toEqual([['/shared', E2, 2]]);
    expect(h.recorded().at(-1)!['stateAfter']).toMatchObject({ created: 0, repointed: 1 });
    const before = h.recorded().length;
    await h.service.periodic();
    await h.service.periodic();
    expect(h.automaticRules()).toHaveLength(1);
    expect(h.recorded()).toHaveLength(before);
  });
});

describe('address reconcile — switches and modes (213 T086)', () => {
  it('updates the known rows and creates no rule while automatic redirects are off; switching them on replays nothing', async () => {
    let on = false;
    const h = harness({ automatic: () => on });
    h.move(E1, address(E1, '/a'));
    await h.service.periodic();
    h.move(E1, address(E1, '/b'));
    await h.service.periodic();
    expect(h.db.rules).toEqual([]);
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/b');
    on = true;
    await h.service.periodic();
    expect(h.db.rules).toEqual([]);
    h.move(E1, address(E1, '/c'));
    await h.service.periodic();
    expect(h.automaticRules().map((r) => r.sourcePath)).toEqual(['/b']);
  });

  it('records current addresses and creates no rule in baseline mode, then clears it', async () => {
    const h = harness();
    h.move(E1, address(E1, '/a'));
    await h.service.periodic();
    h.move(E1, address(E1, '/moved-while-off'));
    await h.state.markBaseline([TYPE]);
    await h.service.periodic();
    expect(h.db.rules).toEqual([]);
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/moved-while-off');
    expect(h.state.baseline.has(TYPE)).toBe(false);
    h.move(E1, address(E1, '/later'));
    await h.service.periodic();
    expect(h.automaticRules().map((r) => r.sourcePath)).toEqual(['/moved-while-off']);
  });

  it('skips a tracking source whose owner is absent entirely', async () => {
    let present = true;
    const h = harness({ ownerPresent: () => present });
    h.move(E1, address(E1, '/a'));
    await h.service.periodic();
    present = false;
    h.move(E1, address(E1, '/b'));
    h.calls.length = 0;
    await h.service.periodic();
    await h.state.addPending(TYPE, [E1]);
    await h.service.drain(TYPE);
    expect(h.calls).toEqual([]);
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/a');
    expect(h.db.rules).toEqual([]);
  });

  it('marks every tracking type for baseline when the module comes back, and an owner\'s types when it does', async () => {
    const present = new Map([
      ['url_redirects', true],
      ['cms', true],
      ['catalog', true],
    ]);
    const marked: string[][] = [];
    const tracker = new ReconcileBaselineTracker({
      isPresent: (id) => present.get(id) === true,
      tracking: () => [
        { entityType: 'cms_page', contributorModuleId: 'cms' },
        { entityType: 'landing_page', contributorModuleId: 'catalog' },
      ],
      mark: async (types) => {
        marked.push([...types].sort());
      },
    });
    await tracker.check();
    expect(marked).toEqual([]);
    present.set('cms', false);
    await tracker.check();
    present.set('cms', true);
    await tracker.check();
    expect(marked).toEqual([['cms_page']]);
    present.set('url_redirects', false);
    await tracker.check();
    present.set('url_redirects', true);
    await tracker.check();
    expect(marked).toEqual([['cms_page'], ['cms_page', 'landing_page']]);
  });
});

describe('address reconcile — the fast path and a deferred page (213 T086, S4)', () => {
  it('drains the pending ids through addressesOf with dependents, and a whole type for an event that names none', async () => {
    const h = harness();
    h.move(E1, address(E1, '/a'));
    h.move(E2, address(E2, '/b'));
    await h.service.periodic();
    h.move(E1, address(E1, '/a2'));
    h.move(E2, address(E2, '/b2'));
    await h.state.addPending(TYPE, [E1]);
    h.calls.length = 0;
    await h.service.drain(TYPE);
    expect(h.calls).toEqual([`addressesOf:${E1}:true`]);
    expect(h.automaticRules().map((r) => r.sourcePath)).toEqual(['/a']);
    await h.state.addPending(TYPE, [PENDING_ALL]);
    h.calls.length = 0;
    await h.service.drain(TYPE);
    expect(h.calls).toEqual([`listAddresses:${A}`, `listAddresses:${B}`]);
    expect(h.automaticRules().map((r) => r.sourcePath).sort()).toEqual(['/a', '/b']);
    expect(h.state.pending.get(TYPE)?.size ?? 0).toBe(0);
  });

  it('puts the ids of a page back and asks for a retry when a change in bulk holds the rules, and loses no move', async () => {
    let busy = true;
    const h = harness({
      record: async (input, run) => {
        if (busy) throw refusalError({ code: 'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS' });
        return run(input);
      },
    });
    h.move(E1, address(E1, '/a'));
    await h.service.periodic();
    h.move(E1, address(E1, '/b'));
    const report = await h.service.periodic();
    expect(report.deferred).toBe(1);
    expect(h.retries).toEqual([TYPE]);
    expect([...(h.state.pending.get(TYPE) ?? [])]).toEqual([E1]);
    expect(h.db.known.get(dbKey(TYPE, address(E1, '/x')))).toBe('/a');
    busy = false;
    await h.service.drain(TYPE);
    expect(h.automaticRules().map((r) => [r.sourcePath, r.targetEntityId])).toEqual([['/a', E1]]);
  });

  it('reads one channel when a change names it, once however many name it, and an inactive one not at all (issue #2966)', async () => {
    const h = harness();
    h.move(E1, address(E1, '/a'), address(E1, '/a', B));
    h.move(E2, address(E2, '/b'));
    await h.service.periodic();
    h.move(E1, address(E1, '/a2'), address(E1, '/a2', B));
    h.move(E2, address(E2, '/b2'));
    await h.state.addPending(TYPE, [E2, pendingChannel(B), pendingChannel('gone')]);
    h.calls.length = 0;
    await h.service.drain(TYPE);
    expect(h.calls).toEqual([`addressesOf:${E2}:true`, `listAddresses:${B}`]);
    expect(h.automaticRules().map((r) => [r.salesChannelId, r.sourcePath])).toEqual([[A, '/b'], [B, '/a']]);
    expect(h.state.pending.get(TYPE)?.size ?? 0).toBe(0);
  });

  it('reads two channels once each, and the whole type alone when it is asked for beside a channel (issue #2966)', async () => {
    const h = harness();
    h.move(E1, address(E1, '/a'));
    await h.state.addPending(TYPE, [pendingChannel(A), pendingChannel(B)]);
    await h.service.drain(TYPE);
    expect(h.calls).toEqual([`listAddresses:${A}`, `listAddresses:${B}`]);
    await h.state.addPending(TYPE, [pendingChannel(B), PENDING_ALL]);
    h.calls.length = 0;
    await h.service.drain(TYPE);
    expect(h.calls).toEqual([`listAddresses:${A}`, `listAddresses:${B}`]);
  });

  it('puts back the channels a failed drain has not read, whichever read failed (issue #2966)', async () => {
    const h = harness();
    const list = h.source.listAddresses!;
    h.source.listAddresses = async (channelId, cursor, limit) => {
      if (channelId === B) throw new Error('owner read failed');
      return list(channelId, cursor, limit);
    };
    await h.state.addPending(TYPE, [pendingChannel(A), pendingChannel(B)]);
    await expect(h.service.drain(TYPE)).rejects.toThrow('owner read failed');
    expect([...(h.state.pending.get(TYPE) ?? [])]).toEqual([pendingChannel(B)]);
    h.source.addressesOf = async () => {
      throw new Error('owner read failed');
    };
    await h.state.addPending(TYPE, [E1]);
    await expect(h.service.drain(TYPE)).rejects.toThrow('owner read failed');
    expect([...(h.state.pending.get(TYPE) ?? [])].sort()).toEqual([E1, pendingChannel(B)].sort());
  });

  it('keeps the channels apart in Redis: a worker of the release before reads every pending member as an id (issue #2966)', async () => {
    const sets = new Map<string, Set<string>>();
    const redis = {
      sadd: async (key: string, ...members: string[]) => {
        sets.set(key, new Set([...(sets.get(key) ?? []), ...members]));
        return members.length;
      },
      spop: async (key: string, count: number) => {
        const out = [...(sets.get(key) ?? [])].slice(0, count);
        for (const member of out) sets.get(key)!.delete(member);
        return out;
      },
    };
    const state = new RedisReconcileState(redis as unknown as ConstructorParameters<typeof RedisReconcileState>[0], 't:');
    await state.addPending(TYPE, [E1, pendingChannel(A), PENDING_ALL]);
    expect([...sets.get(`t:reconcile-pending:${TYPE}`)!].sort()).toEqual([PENDING_ALL, E1]);
    expect([...sets.get(`t:reconcile-pending-channels:${TYPE}`)!]).toEqual([A]);
    expect((await state.popPending(TYPE, 10)).sort()).toEqual([PENDING_ALL, E1]);
    expect(await state.popPending(TYPE, 10)).toEqual([pendingChannel(A)]);
    expect(await state.popPending(TYPE, 10)).toEqual([]);
  });

  it('puts the popped ids back when a drain fails otherwise', async () => {
    const h = harness();
    h.source.addressesOf = async () => {
      throw new Error('owner read failed');
    };
    await h.state.addPending(TYPE, [E1, E2]);
    await expect(h.service.drain(TYPE)).rejects.toThrow('owner read failed');
    expect([...(h.state.pending.get(TYPE) ?? [])].sort()).toEqual([E1, E2]);
  });
});

describe('address reconcile — chains cannot form, and moving back forms no loop (213 T086, review 8a)', () => {
  const compilerRules = (rules: readonly StoredRule[]): CompilerRule[] =>
    rules.map((r, i) => ({
      id: r.id,
      salesChannelId: r.salesChannelId,
      languageCode: r.languageCode,
      matchType: r.matchType,
      sourcePath: r.sourcePath,
      sourcePathFolded: r.sourcePathFolded,
      sourceQuery: null,
      queryHandling: 'ignore',
      applies: r.applies,
      statusCode: r.statusCode,
      targetKind: r.targetKind,
      targetPath: null,
      targetUrl: null,
      targetEntityType: r.targetEntityType,
      targetEntityId: r.targetEntityId,
      keepRemainder: false,
      enabled: true,
      origin: r.origin,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    }));

  async function compileA(h: ReturnType<typeof harness>) {
    return compileChannel({
      channel: { id: A, active: true, anonymousAccess: true, defaultLanguage: 'en-US', prefixDefaultLanguage: false, languages: ['en-US'], caseSensitive: false, notFoundLog: false },
      rules: compilerRules(h.db.rules),
      allowedHosts: [],
      ownHosts: [],
      sources: { list: () => [{ source: h.source }], lookup: (type) => (type === TYPE ? { source: h.source } : null) },
      previous: null,
    });
  }
  const req = (path: string) => ({ rawPath: path, search: '', language: { code: 'en-US', logicalPath: path, prefix: '' } });

  it('lands a → b → c on the entity from both former addresses', async () => {
    const h = harness();
    for (const path of ['/a', '/b', '/c']) {
      h.move(E1, address(E1, path));
      await h.service.periodic();
    }
    expect(h.automaticRules().map((r) => r.sourcePath).sort()).toEqual(['/a', '/b']);
    const result = await compileA(h);
    expect(matchRedirect(result.publicMap, req('/a'))).toMatchObject({ kind: 'redirect', location: '/c', status: 308 });
    expect(matchRedirect(result.publicMap, req('/b'))).toMatchObject({ kind: 'redirect', location: '/c', status: 308 });
  });

  it('keeps b → entity in force and a → entity dormant after a → b → a, with no loop in the graph check or the compiled map', async () => {
    const h = harness();
    for (const path of ['/a', '/b', '/a']) {
      h.move(E1, address(E1, path));
      await h.service.periodic();
    }
    expect(h.automaticRules().map((r) => r.sourcePath).sort()).toEqual(['/a', '/b']);
    const result = await compileA(h);
    expect(matchRedirect(result.publicMap, req('/b'))).toMatchObject({ kind: 'redirect', location: '/a' });
    expect(matchRedirect(result.publicMap, req('/a'))).toBeNull();
    expect(result.warnings.map((w) => w.code)).not.toContain('dropped_loop');
    expect(result.warnings).toContainEqual({ ruleId: h.automaticRules().find((r) => r.sourcePath === '/a')!.id, code: 'shadowed_by_live_page' });

    const graphRules: GraphRule[] = compilerRules(h.db.rules).map((r) => ({ ...r, version: 1 }));
    const facts = { languages: ['en-US'], defaultLanguage: 'en-US', prefixDefaultLanguage: false };
    const report = await checkRuleGraph({
      changed: graphRules,
      store: memoryGraphStore(graphRules),
      channels: [{ id: A, defaultLanguage: 'en-US', hosts: [], caseSensitive: false, urlLanguages: channelUrlLanguages(facts), aliases: channelUrlLanguageAliases(facts) }],
      allowedHosts: [],
    });
    expect(report.loops).toEqual([]);
    expect(report.chains).toEqual([]);
  });
});

describe('address reconcile — what it does not touch (213 T086)', () => {
  it('reads every channel and creates rules only on the channel of each move', async () => {
    const h = harness();
    const spy = vi.spyOn(h.source, 'listAddresses');
    await h.service.periodic();
    expect(spy.mock.calls.map((call) => call[0])).toEqual([A, B]);
  });
});
