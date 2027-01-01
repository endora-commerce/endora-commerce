import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import {
  addressClassKey,
  URL_REDIRECT_PATTERNS_PER_CHANNEL,
  URL_REDIRECT_RULES_PER_CHANNEL,
  URL_REDIRECTS_RULES_CHANGED_EVENT,
  type AddressClass,
  type CompiledEntityAddresses,
  type UrlAddressSource,
  type UrlRedirectUndoConflict,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { UrlRedirectImport } from '../entities/url-redirect-import.entity.js';
import { UrlRedirectOperation } from '../entities/url-redirect-operation.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { UrlAddressSourceRegistry } from '../services/address-source-registry.js';
import { BulkDeletionService } from '../services/bulk-deletion.service.js';
import { naturalKeyHash } from '../services/natural-key.js';
import { RuleService } from '../services/rule.service.js';
import { createRuleValidatorStore, RuleValidator, type RuleValidatorChannel } from '../services/rule-validator.js';
import { makeBulkUpdateRulesCommand, makeDeleteRuleCommand, ruleAuditState } from './rule.commands.js';

/**
 * `specs/213-url-redirects/` T118 — `url_redirect.operation.undo` on the real Command Bus, with the
 * real validator and graph check over an in-memory entity manager (owner ruling OD-1; research
 * R-22 §3 – §4; `contracts/admin-api.md` §2a):
 *
 * - a full restore brings every rule back with its id, values, telemetry and creation time, a bumped
 *   version and a **recomputed** natural-key hash, keeps an `import_id` only while the import exists,
 *   records one audit entry of ids and counts and announces the restored channels once;
 * - the per-rule conflicts — `source_taken` in both channel modes (owner ruling OD-2),
 *   `changed_since_operation`, `loop`, `chain` and `no_longer_valid` (one per code, and the limit in
 *   the order the rules were created) — leave the rule out and every other rule restored;
 * - a retry considers only records never restored (S1), and the status is computed over the whole
 *   operation (S2).
 *
 * What needs real transactions — a create racing the undo's locks (S3), two undos of one operation,
 * and an import's revert after a restore — is `backend/test/integration/url_redirects/operation-undo.test.ts`.
 */

const RETAIL = '21300000-0000-4000-8000-0000000118c1';
const WHOLESALE = '21300000-0000-4000-8000-0000000118c2';
const ENTITY = '21300000-0000-4000-8000-0000000118e1';
const IMPORT = '21300000-0000-4000-8000-0000000118f1';
const DAY_MS = 24 * 60 * 60_000;

let sequence = 0;
const nextId = (): string => `21300000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;

// ---------------------------------------------------------------------------------------------
// An in-memory entity manager: equality, `$in`, `$ne`, `$gt`, `$or` and `$and`; a `null` and an
// absent column are one. Lock statements are recorded, in order.
// ---------------------------------------------------------------------------------------------

type Row = Record<string, unknown>;

function same(actual: unknown, expected: unknown): boolean {
  if (actual instanceof Date && expected instanceof Date) return actual.getTime() === expected.getTime();
  return (actual ?? null) === (expected ?? null);
}

function matches(candidate: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === '$or') return (value as Record<string, unknown>[]).some((alt) => matches(candidate, alt));
    if (key === '$and') return (value as Record<string, unknown>[]).every((alt) => matches(candidate, alt));
    const actual = candidate[key];
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      const op = value as Record<string, unknown>;
      if ('$in' in op) return (op['$in'] as unknown[]).some((v) => same(actual, v));
      if ('$ne' in op) return !same(actual, op['$ne']);
      if ('$gt' in op) {
        const bound = op['$gt'];
        return bound instanceof Date ? actual instanceof Date && actual.getTime() > bound.getTime() : String(actual) > String(bound);
      }
    }
    return same(actual, value);
  });
}

function memoryOrm() {
  const tables = new Map<unknown, Row[]>([
    [UrlRedirectRule, []],
    [UrlRedirectOperation, []],
    [UrlRedirectImport, []],
  ]);
  const table = (entity: unknown): Row[] => tables.get(entity) as Row[];
  const classOf = (row: Row): unknown =>
    row instanceof UrlRedirectOperation ? UrlRedirectOperation : row instanceof UrlRedirectImport ? UrlRedirectImport : UrlRedirectRule;
  const pending: Array<{ row: Row; kind: 'persist' | 'remove' }> = [];
  const locks: string[] = [];
  const sortRows = (rows: Row[], orderBy: Record<string, string> | undefined): Row[] => {
    if (orderBy === undefined) return rows;
    return [...rows].sort((a, b) => {
      for (const [key, dir] of Object.entries(orderBy)) {
        const av = a[key] ?? null;
        const bv = b[key] ?? null;
        if (same(av, bv)) continue;
        const cmp = av instanceof Date && bv instanceof Date ? av.getTime() - bv.getTime() : String(av) < String(bv) ? -1 : 1;
        return dir.startsWith('desc') ? -cmp : cmp;
      }
      return 0;
    });
  };
  const em = {
    async findOne(entity: unknown, where: Record<string, unknown>) {
      return table(entity).find((row) => matches(row, where)) ?? null;
    },
    async find(entity: unknown, where: Record<string, unknown> = {}, options: { orderBy?: Record<string, string>; limit?: number; offset?: number } = {}) {
      const found = sortRows(table(entity).filter((row) => matches(row, where)), options.orderBy);
      const offset = options.offset ?? 0;
      return found.slice(offset, options.limit === undefined ? undefined : offset + options.limit);
    },
    async count(entity: unknown, where: Record<string, unknown> = {}) {
      let n = 0;
      for (const row of table(entity)) if (matches(row, where)) n += 1;
      return n;
    },
    create(entity: new () => object, data: Row) {
      return Object.assign(new entity(), data);
    },
    persist(row: Row) {
      if (!table(classOf(row)).includes(row) && !pending.some((p) => p.row === row)) pending.push({ row, kind: 'persist' });
      return em;
    },
    remove(row: Row) {
      pending.push({ row, kind: 'remove' });
      return em;
    },
    async flush() {
      for (const { row, kind } of pending.splice(0)) {
        const rows = table(classOf(row));
        if (kind === 'persist') rows.push(row);
        else {
          const at = rows.indexOf(row);
          if (at >= 0) rows.splice(at, 1);
        }
      }
    },
    async execute(sql: string, params: unknown[] = []) {
      if (sql.includes('pg_advisory_xact_lock')) locks.push(sql.includes('hashtextextended') ? `rules` : `nk:${String(params[0])}`);
      return [];
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
    fork() {
      return em;
    },
  };
  const audits: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('an undo wrote its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const eventBus = new EventBus<Record<string, EventBase>>();
  eventBus.on(URL_REDIRECTS_RULES_CHANGED_EVENT, (payload) => {
    events.push(payload as unknown as Record<string, unknown>);
  });
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  return {
    em: em as unknown as EntityManager,
    rules: table(UrlRedirectRule) as unknown as UrlRedirectRule[],
    operations: table(UrlRedirectOperation) as unknown as UrlRedirectOperation[],
    imports: table(UrlRedirectImport) as unknown as UrlRedirectImport[],
    locks,
    audits,
    events,
    bus: new CommandBus(orm, audit, eventBus),
  };
}

interface RuleFields {
  readonly id?: string;
  readonly source: string;
  readonly target?: string;
  readonly targetUrl?: string;
  readonly entityId?: string;
  readonly channel?: string | null;
  readonly language?: string | null;
  readonly matchType?: 'exact' | 'prefix' | 'pattern';
  readonly enabled?: boolean;
  readonly createdAt?: string;
  readonly hitCount?: string;
  readonly lastHitAt?: string | null;
  readonly importId?: string | null;
  readonly version?: number;
  /** A hash written before owner ruling OD-2, over the folded source. */
  readonly staleHash?: boolean;
}

/** A stored rule, as the migrations' columns hold it. */
function rule(fields: RuleFields): UrlRedirectRule {
  const salesChannelId = fields.channel === undefined ? RETAIL : fields.channel;
  const languageCode = fields.language ?? null;
  const matchType = fields.matchType ?? 'exact';
  const targetKind = fields.entityId !== undefined ? 'entity' : fields.targetUrl !== undefined ? 'url' : fields.target === undefined ? 'none' : 'path';
  const folded = fields.source.toLowerCase();
  return Object.assign(new UrlRedirectRule(), {
    id: fields.id ?? nextId(),
    salesChannelId,
    languageCode,
    matchType,
    sourcePath: fields.source,
    sourcePathFolded: folded,
    sourceQuery: null,
    sourceQueryKey: '',
    sourceDisplay: fields.source,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: targetKind === 'none' ? 410 : 301,
    targetKind,
    targetPath: targetKind === 'path' ? fields.target : null,
    targetUrl: fields.targetUrl ?? null,
    targetEntityType: fields.entityId === undefined ? null : 'product',
    targetEntityId: fields.entityId ?? null,
    keepRemainder: false,
    enabled: fields.enabled ?? true,
    origin: fields.importId == null ? 'manual' : 'import',
    importId: fields.importId ?? null,
    note: null,
    hitCount: fields.hitCount ?? '0',
    lastHitAt: fields.lastHitAt == null ? null : new Date(fields.lastHitAt),
    naturalKeyHash: naturalKeyHash({ salesChannelId, languageCode, matchType, sourcePath: fields.staleHash === true ? folded : fields.source, sourceQueryKey: '' }),
    version: fields.version ?? 1,
    createdAt: new Date(fields.createdAt ?? '2026-12-01T00:00:00Z'),
    updatedAt: new Date(fields.createdAt ?? '2026-12-01T00:00:00Z'),
  });
}

/** What the world reads from settings, channels and the one entity source; changed by a test between delete and undo. */
interface WorldState {
  caseSensitive: Record<string, boolean>;
  reserved: string[];
  hosts: string;
  missing: string[];
  live: string[];
  languages: Record<string, string[]>;
}

function world() {
  const db = memoryOrm();
  const state: WorldState = {
    caseSensitive: { [RETAIL]: false, [WHOLESALE]: true },
    reserved: [],
    hosts: 'partner.example',
    missing: [],
    live: [],
    languages: { [RETAIL]: ['en', 'de'], [WHOLESALE]: ['en'] },
  };
  const channels = async (): Promise<RuleValidatorChannel[]> => [
    { id: RETAIL, active: true, anonymousAccess: true, defaultLanguage: 'en', prefixDefaultLanguage: false, languages: state.languages[RETAIL] ?? [] },
    { id: WHOLESALE, active: true, anonymousAccess: true, defaultLanguage: 'en', prefixDefaultLanguage: false, languages: state.languages[WHOLESALE] ?? [] },
  ];
  const settings = {
    async getMany(codes: string[], salesChannelId: string | null) {
      const out = new Map<string, { ok: true; value: unknown }>();
      for (const code of codes) {
        if (code === 'url_redirects.case_sensitive' && salesChannelId !== null) out.set(code, { ok: true, value: state.caseSensitive[salesChannelId] === true });
        if (code === 'cms.reserved_slug_segments') out.set(code, { ok: true, value: state.reserved });
        if (code === 'url_redirects.allowed_external_hosts') out.set(code, { ok: true, value: state.hosts });
      }
      return out as never;
    },
  };
  const source: UrlAddressSource = {
    entityType: 'product',
    changeEvents: [],
    tracksMoves: false,
    async compileAddresses(_channelId, ids) {
      return new Map<string, CompiledEntityAddresses>(ids.map((id) => [id, { visibility: 'public', paths: new Map([['en', `/p/${id.slice(-4)}`]]) }]));
    },
    async visibleAddress() {
      return null;
    },
    async classifyPaths(_channelId, items) {
      const out = new Map<string, AddressClass>();
      for (const item of items) if (state.live.includes(item.logicalPath)) out.set(addressClassKey(item.languageCode, item.logicalPath), 'live');
      return out;
    },
    async resolveKeys() {
      return new Map();
    },
    async visibleToAdmin(ids) {
      return new Set(ids);
    },
    async missing(ids) {
      return new Set(ids.filter((id) => state.missing.includes(id)));
    },
    async formerAddresses() {
      return { items: [], next: null };
    },
  };
  const registry = new UrlAddressSourceRegistry();
  registry.register(source, 'catalog');
  const validator = new RuleValidator({ channels, settings, registry, store: createRuleValidatorStore(() => db.em) });
  const rules = new RuleService({
    emFactory: () => db.em,
    commandBus: db.bus,
    validator,
    registry,
    channels,
    snapshots: async () => new Map(),
    defaultChannelId: async () => RETAIL,
  });
  const deletions = new BulkDeletionService({
    emFactory: () => db.em,
    commandBus: db.bus,
    validator,
    graph: (drafts, em, removal, locked) => rules.checkGraph(drafts, em, removal, locked),
    channels,
    adminNames: async () => new Map(),
  });
  const asSystem = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('url_redirects unit test: operation undo', fn);
  return {
    ...db,
    state,
    deletions,
    asSystem,
    seed(...rows: UrlRedirectRule[]): UrlRedirectRule[] {
      db.rules.push(...rows);
      return rows;
    },
    /** Many rows, one at a time: a spread of 100 000 arguments exceeds the call stack. */
    seedAll(rows: readonly UrlRedirectRule[]): void {
      for (const row of rows) db.rules.push(row);
    },
    /** Bulk-deletes `ids` through the Command and answers the operation id. */
    async bulkDelete(ids: readonly string[]): Promise<string> {
      const result = await asSystem(() => db.bus.run(makeBulkUpdateRulesCommand({ ids, action: 'delete' })));
      expect(result.operationId).not.toBeNull();
      return result.operationId as string;
    },
    undo(operationId: string) {
      return asSystem(() => deletions.undo(operationId));
    },
    find(id: string): UrlRedirectRule | undefined {
      return db.rules.find((row) => row.id === id);
    },
    operation(id: string): UrlRedirectOperation {
      return db.operations.find((row) => row.id === id) as UrlRedirectOperation;
    },
  };
}

const conflictOf = (conflicts: readonly UrlRedirectUndoConflict[], ruleId: string) => conflicts.find((c) => c.ruleId === ruleId);

// ---------------------------------------------------------------------------------------------
// Full restore (R-22 §4)
// ---------------------------------------------------------------------------------------------

describe('url_redirect.operation.undo — a full restore (213 T118, R-22 §4)', () => {
  it('brings every rule back with its id, values, telemetry and creation time, a bumped version and a recomputed hash', async () => {
    const w = world();
    w.imports.push(Object.assign(new UrlRedirectImport(), { id: IMPORT, fileName: 'a.csv', createdAt: new Date('2026-11-01T00:00:00Z') }));
    const [a, b, c] = w.seed(
      rule({ source: '/Old-A', target: '/new-a', version: 3, createdAt: '2025-03-01T00:00:00Z', hitCount: '42', lastHitAt: '2026-12-10T00:00:00Z', staleHash: true }),
      rule({ source: '/old-b', target: '/new-b', channel: WHOLESALE, importId: IMPORT }),
      rule({ source: '/old-c', target: '/new-c', channel: null, importId: '21300000-0000-4000-8000-0000000118f9' }),
    ) as [UrlRedirectRule, UrlRedirectRule, UrlRedirectRule];
    const states = [a, b, c].map((row) => ({ ...ruleAuditState(row) }));
    const operationId = await w.bulkDelete([a.id, b.id, c.id]);
    expect(w.rules).toHaveLength(0);
    w.audits.length = 0;
    w.events.length = 0;

    const answer = await w.undo(operationId);
    expect(answer).toEqual({ operationId, undoStatus: 'reverted', restored: 3, conflicts: [] });

    const restoredA = w.find(a.id) as UrlRedirectRule;
    expect(restoredA).toMatchObject({
      sourcePath: '/Old-A',
      sourceDisplay: '/Old-A',
      targetPath: '/new-a',
      hitCount: '42',
      lastHitAt: new Date('2026-12-10T00:00:00Z'),
      createdAt: new Date('2025-03-01T00:00:00Z'),
      version: 4,
    });
    // The stored hash was over the folded source (before OD-2); the restore writes the current one.
    expect(states[0]?.['naturalKeyHash']).not.toBe(naturalKeyHash({ salesChannelId: RETAIL, languageCode: null, matchType: 'exact', sourcePath: '/Old-A', sourceQueryKey: '' }));
    expect(restoredA.naturalKeyHash).toBe(naturalKeyHash({ salesChannelId: RETAIL, languageCode: null, matchType: 'exact', sourcePath: '/Old-A', sourceQueryKey: '' }));
    // The import still exists: its id stays. The other import is gone: the rule comes back without one.
    expect(w.find(b.id)).toMatchObject({ importId: IMPORT, version: 2, hitCount: '0', lastHitAt: null });
    expect(w.find(c.id)?.importId).toBeNull();
    for (const [i, row] of [a, b, c].entries()) {
      const { naturalKeyHash: _hash, version: _version, importId: _import, ...values } = states[i] as Record<string, unknown>;
      expect(ruleAuditState(w.find(row.id) as UrlRedirectRule)).toMatchObject(values);
    }

    const operation = w.operation(operationId);
    expect(operation).toMatchObject({ undoStatus: 'reverted', lastConflicts: null });
    expect([...operation.restoredRuleIds].sort()).toEqual([a.id, b.id, c.id].sort());
    expect(operation.undoneAt).toBeInstanceOf(Date);
    expect(operation.undoOperationId).toMatch(/^[0-9a-f-]{36}$/);

    expect(w.audits).toHaveLength(1);
    expect(w.audits[0]).toMatchObject({
      action: 'url_redirect.operation.undo',
      objectType: 'url_redirect_operation',
      objectId: operationId,
      stateBefore: { operationId, undoStatus: 'none' },
      stateAfter: {
        operationId,
        undoOperationId: operation.undoOperationId,
        undoStatus: 'reverted',
        restoredCount: 3,
        conflictCount: 0,
        conflicts: [],
      },
    });
    const after = w.audits[0]?.['stateAfter'] as Record<string, unknown>;
    expect([...(after['restoredRuleIds'] as string[])].sort()).toEqual([a.id, b.id, c.id].sort());
    // Ids and counts only: no rule state is recorded by the undo.
    expect(JSON.stringify(w.audits[0])).not.toMatch(/new-a|sourcePath|targetPath/);

    // Once, after commit, with the restored channels: an all-channels rule among them is `null`.
    expect(w.events).toHaveLength(1);
    expect(w.events[0]?.['salesChannelIds']).toBeNull();
  });

  it('announces the restored channels when no all-channels rule is among them', async () => {
    const w = world();
    const [a, b] = w.seed(rule({ source: '/a', target: '/x' }), rule({ source: '/b', target: '/y', channel: WHOLESALE })) as [UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([a.id, b.id]);
    w.events.length = 0;
    await w.undo(operationId);
    expect(w.events).toHaveLength(1);
    expect(w.events[0]?.['salesChannelIds']).toEqual([RETAIL, WHOLESALE].sort());
  });

  it('takes the natural-key locks in ascending order, then url_redirects:rules (R-22 §3 step 1)', async () => {
    const w = world();
    const rows = w.seed(rule({ source: '/l1', target: '/x' }), rule({ source: '/L2', target: '/x' }), rule({ source: '/l3', target: '/x', channel: null }));
    const operationId = await w.bulkDelete(rows.map((row) => row.id));
    w.locks.length = 0;
    await w.undo(operationId);
    const keys = w.locks.slice(0, 3).map((lock) => BigInt(lock.slice(3)));
    expect(w.locks.slice(0, 3).every((lock) => lock.startsWith('nk:'))).toBe(true);
    expect(keys).toEqual([...keys].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
    expect(w.locks[3]).toBe('rules');
  });
});

// ---------------------------------------------------------------------------------------------
// source_taken, both channel modes (owner ruling OD-2)
// ---------------------------------------------------------------------------------------------

describe('url_redirect.operation.undo — source_taken (213 T118, OD-2)', () => {
  it('on a case-sensitive channel: the exact key is a conflict, a case variant is not', async () => {
    const w = world();
    const [exact, variant, other] = w.seed(
      rule({ source: '/Same', target: '/x', channel: WHOLESALE }),
      rule({ source: '/Case', target: '/x', channel: WHOLESALE }),
      rule({ source: '/other', target: '/x', channel: WHOLESALE }),
    ) as [UrlRedirectRule, UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([exact.id, variant.id, other.id]);
    const [newer, newerVariant] = w.seed(rule({ source: '/Same', target: '/newer', channel: WHOLESALE }), rule({ source: '/case', target: '/newer', channel: WHOLESALE }));
    const answer = await w.undo(operationId);
    expect(answer.undoStatus).toBe('partially_reverted');
    expect(answer.restored).toBe(2);
    expect(answer.conflicts).toEqual([{ ruleId: exact.id, sourceDisplay: '/Same', reason: 'source_taken', details: { ruleId: newer?.id } }]);
    expect(w.find(variant.id)).toBeDefined();
    expect(w.find(other.id)).toBeDefined();
    expect(w.find(newer?.id as string)).toMatchObject({ targetPath: '/newer', version: 1 });
    expect(w.find(newerVariant?.id as string)).toMatchObject({ targetPath: '/newer', version: 1 });
  });

  it('on a case-insensitive channel: the exact key and a case variant are both conflicts', async () => {
    const w = world();
    const [exact, variant, other] = w.seed(rule({ source: '/Same', target: '/x' }), rule({ source: '/Case', target: '/x' }), rule({ source: '/other', target: '/x' })) as [
      UrlRedirectRule,
      UrlRedirectRule,
      UrlRedirectRule,
    ];
    const operationId = await w.bulkDelete([exact.id, variant.id, other.id]);
    const [newer, newerVariant] = w.seed(rule({ source: '/Same', target: '/newer' }), rule({ source: '/case', target: '/newer' }));
    const answer = await w.undo(operationId);
    expect(answer).toMatchObject({ undoStatus: 'partially_reverted', restored: 1 });
    expect(conflictOf(answer.conflicts, exact.id)).toEqual({ ruleId: exact.id, sourceDisplay: '/Same', reason: 'source_taken', details: { ruleId: newer?.id } });
    expect(conflictOf(answer.conflicts, variant.id)).toEqual({ ruleId: variant.id, sourceDisplay: '/Case', reason: 'source_taken', details: { ruleId: newerVariant?.id } });
    expect(w.find(other.id)).toBeDefined();
    expect(w.find(exact.id)).toBeUndefined();
  });

  it('restores the older of two deleted case variants on a case-insensitive channel and refuses the other, naming the first', async () => {
    const w = world();
    const [younger, older] = w.seed(
      rule({ id: '21300000-0000-4000-8000-0000000118a1', source: '/Twin', target: '/x', createdAt: '2026-06-01T00:00:00Z' }),
      rule({ id: '21300000-0000-4000-8000-0000000118a9', source: '/twin', target: '/y', createdAt: '2026-01-01T00:00:00Z', staleHash: false }),
    ) as [UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([younger.id, older.id]);
    const answer = await w.undo(operationId);
    expect(answer.restored).toBe(1);
    expect(answer.conflicts).toEqual([{ ruleId: younger.id, sourceDisplay: '/Twin', reason: 'source_taken', details: { ruleId: older.id } }]);
    expect(w.find(older.id)).toBeDefined();
  });

  it('refuses an all-channels rule when a case-insensitive channel holds a folded duplicate of it', async () => {
    const w = world();
    const [shared] = w.seed(rule({ source: '/Everywhere', target: '/x', channel: null })) as [UrlRedirectRule];
    const operationId = await w.bulkDelete([shared.id]);
    const [duplicate] = w.seed(rule({ source: '/everywhere', target: '/newer', channel: null }));
    const answer = await w.undo(operationId);
    expect(answer).toMatchObject({ undoStatus: 'none', restored: 0 });
    expect(answer.conflicts).toEqual([{ ruleId: shared.id, sourceDisplay: '/Everywhere', reason: 'source_taken', details: { ruleId: duplicate?.id } }]);
  });

  it('refuses a rule whose key was created after the delete committed (S3, committed before the undo)', async () => {
    const w = world();
    const [deleted] = w.seed(rule({ source: '/raced', target: '/x' })) as [UrlRedirectRule];
    const operationId = await w.bulkDelete([deleted.id]);
    const [created] = w.seed(rule({ source: '/raced', target: '/created' }));
    const answer = await w.undo(operationId);
    expect(answer.conflicts).toEqual([{ ruleId: deleted.id, sourceDisplay: '/raced', reason: 'source_taken', details: { ruleId: created?.id } }]);
  });
});

// ---------------------------------------------------------------------------------------------
// changed_since_operation (R-22 §3 step 7)
// ---------------------------------------------------------------------------------------------

describe('url_redirect.operation.undo — changed_since_operation (213 T118)', () => {
  it('leaves a rule with the record\'s id that differs from its state before, and counts one that equals it as restored', async () => {
    const w = world();
    const [edited, unchanged, plain] = w.seed(rule({ source: '/edited', target: '/x' }), rule({ source: '/unchanged', target: '/x' }), rule({ source: '/plain', target: '/x' })) as [
      UrlRedirectRule,
      UrlRedirectRule,
      UrlRedirectRule,
    ];
    const kept = { edited: ruleAuditState(edited), unchanged: ruleAuditState(unchanged) };
    const operationId = await w.bulkDelete([edited.id, unchanged.id, plain.id]);
    // As a restore that was never recorded on the operation would leave them: one edited since, one as it was.
    w.seed(
      Object.assign(rule({ id: edited.id, source: '/edited', target: '/edited-since' }), { version: (kept.edited['version'] as number) + 2 }),
      Object.assign(rule({ id: unchanged.id, source: '/unchanged', target: '/x' }), { version: (kept.unchanged['version'] as number) + 1 }),
    );
    const answer = await w.undo(operationId);
    expect(answer.conflicts).toEqual([{ ruleId: edited.id, sourceDisplay: '/edited', reason: 'changed_since_operation' }]);
    expect(answer.restored).toBe(2);
    expect(w.find(edited.id)).toMatchObject({ targetPath: '/edited-since' });
    expect([...w.operation(operationId).restoredRuleIds].sort()).toEqual([unchanged.id, plain.id].sort());
  });
});

// ---------------------------------------------------------------------------------------------
// loop and chain: the graph check once, nothing flattened (R-22 §3 step 5)
// ---------------------------------------------------------------------------------------------

describe('url_redirect.operation.undo — loop and chain (213 T118)', () => {
  it('refuses a candidate that a rule created since would close a loop with, naming the cycle', async () => {
    const w = world();
    const [a, other] = w.seed(rule({ source: '/loop-a', target: '/loop-b' }), rule({ source: '/fine', target: '/x' })) as [UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([a.id, other.id]);
    const [b] = w.seed(rule({ source: '/loop-b', target: '/loop-a' })) as [UrlRedirectRule];
    const answer = await w.undo(operationId);
    const conflict = conflictOf(answer.conflicts, a.id);
    expect(conflict).toMatchObject({ reason: 'loop', sourceDisplay: '/loop-a' });
    expect([...((conflict as { details: { ruleIds: string[] } }).details.ruleIds)].sort()).toEqual([a.id, b.id].sort());
    expect(w.find(other.id)).toBeDefined();
    expect(w.find(b.id)).toMatchObject({ targetPath: '/loop-a', version: 1 });
  });

  it('refuses every candidate of a three-rule cycle across candidates and rules in force', async () => {
    const w = world();
    const [x, y] = w.seed(rule({ source: '/c3-x', target: '/c3-y' }), rule({ source: '/c3-y', target: '/c3-z' })) as [UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([x.id, y.id]);
    const [z] = w.seed(rule({ source: '/c3-z', target: '/c3-x' })) as [UrlRedirectRule];
    const answer = await w.undo(operationId);
    expect(answer).toMatchObject({ undoStatus: 'none', restored: 0 });
    for (const id of [x.id, y.id]) {
      const conflict = conflictOf(answer.conflicts, id) as { reason: string; details: { ruleIds: string[] } };
      expect(conflict.reason).toBe('loop');
      expect([...conflict.details.ruleIds].sort()).toEqual([x.id, y.id, z.id].sort());
    }
  });

  it('refuses a candidate whose target is a rule\'s source, and one that is a rule\'s target, rewriting neither rule', async () => {
    const w = world();
    const [head, tail, fine] = w.seed(rule({ source: '/ch-c', target: '/ch-d' }), rule({ source: '/ch-f', target: '/ch-g' }), rule({ source: '/ch-ok', target: '/x' })) as [
      UrlRedirectRule,
      UrlRedirectRule,
      UrlRedirectRule,
    ];
    const operationId = await w.bulkDelete([head.id, tail.id, fine.id]);
    const [downstream, upstream] = w.seed(rule({ source: '/ch-d', target: '/ch-e' }), rule({ source: '/ch-e2', target: '/ch-f' })) as [UrlRedirectRule, UrlRedirectRule];
    const answer = await w.undo(operationId);
    expect(conflictOf(answer.conflicts, head.id)).toMatchObject({ reason: 'chain', details: { chain: [head.id, downstream.id] } });
    expect(conflictOf(answer.conflicts, tail.id)).toMatchObject({ reason: 'chain', details: { chain: [upstream.id, tail.id] } });
    expect(answer.restored).toBe(1);
    expect(w.find(downstream.id)).toMatchObject({ targetPath: '/ch-e', version: 1 });
    expect(w.find(upstream.id)).toMatchObject({ targetPath: '/ch-f', version: 1 });
  });
});

// ---------------------------------------------------------------------------------------------
// no_longer_valid: a save's refusals today (R-22 §3 step 4, T138)
// ---------------------------------------------------------------------------------------------

describe('url_redirect.operation.undo — no_longer_valid (213 T118, T138)', () => {
  it.each([
    ['URL_REDIRECT_SOURCE_PROTECTED', { source: '/members/area', target: '/x' }, (s: WorldState): void => {
      s.reserved.push('members');
    }],
    ['URL_REDIRECT_TARGET_OFFSITE', { source: '/out', targetUrl: 'https://partner.example/x' }, (s: WorldState): void => {
      s.hosts = '';
    }],
    ['URL_REDIRECT_TARGET_ENTITY_NOT_FOUND', { source: '/to-product', entityId: ENTITY }, (s: WorldState): void => {
      s.missing.push(ENTITY);
    }],
    ['URL_REDIRECT_LANGUAGE_NOT_SERVED', { source: '/sprache', target: '/x', language: 'de' }, (s: WorldState): void => {
      s.languages[RETAIL] = ['en'];
    }],
  ] as const)('refuses %s and restores the rest', async (code, fields, change) => {
    const w = world();
    const [refused, fine] = w.seed(rule(fields as RuleFields), rule({ source: '/still-fine', target: '/x' })) as [UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([refused.id, fine.id]);
    change(w.state);
    const answer = await w.undo(operationId);
    expect(answer.conflicts).toEqual([{ ruleId: refused.id, sourceDisplay: refused.sourceDisplay, reason: 'no_longer_valid', details: { code } }]);
    expect(answer.restored).toBe(1);
    expect(w.find(fine.id)).toBeDefined();
  });

  it('restores a rule over a page that went live since: shadowing is not a conflict', async () => {
    const w = world();
    const [over] = w.seed(rule({ source: '/now-live', target: '/x' })) as [UrlRedirectRule];
    const operationId = await w.bulkDelete([over.id]);
    w.state.live.push('/now-live');
    const answer = await w.undo(operationId);
    expect(answer).toMatchObject({ undoStatus: 'reverted', restored: 1, conflicts: [] });
  });
});

// ---------------------------------------------------------------------------------------------
// The limit, in the order the rules were created (S5)
// ---------------------------------------------------------------------------------------------

/** Disabled rules filling a channel: counted by the limits, out of the graph. Plain rows, to stay light. */
function fillers(count: number, channel: string | null, matchType: 'exact' | 'pattern' = 'exact'): UrlRedirectRule[] {
  const out: UrlRedirectRule[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      id: `fill-${channel ?? 'all'}-${matchType}-${i}`,
      salesChannelId: channel,
      matchType,
      enabled: false,
      sourcePath: `/fill-${i}`,
      sourcePathFolded: `/fill-${i}`,
      naturalKeyHash: `fill-${channel ?? 'all'}-${matchType}-${i}`,
    } as unknown as UrlRedirectRule);
  }
  return out;
}

describe('url_redirect.operation.undo — the limit in creation order (213 T118, S5)', () => {
  const FIVE = ['2026-01-05', '2026-01-02', '2026-01-04', '2026-01-01', '2026-01-03'];

  it(`restores the two oldest of five onto a channel filled to ${URL_REDIRECT_RULES_PER_CHANNEL - 2}, the same on a retry`, async () => {
    const w = world();
    const rows = w.seed(...FIVE.map((day, i) => rule({ source: `/lim-${i}`, target: '/x', createdAt: `${day}T00:00:00Z` })));
    const operationId = await w.bulkDelete(rows.map((row) => row.id));
    // Fill the channel to two places short of its limit, counting what is left on it.
    const left = w.rules.filter((row) => row.salesChannelId === RETAIL || row.salesChannelId === null).length;
    w.seedAll(fillers(URL_REDIRECT_RULES_PER_CHANNEL - 2 - left, RETAIL));
    const answer = await w.undo(operationId);
    const oldest = [rows[3], rows[1]].map((row) => row?.id as string);
    expect(answer.restored).toBe(2);
    expect(oldest.every((id) => w.find(id) !== undefined)).toBe(true);
    const refused = rows.filter((row) => !oldest.includes(row.id)).map((row) => row.id);
    expect(answer.conflicts.map((c) => c.ruleId).sort()).toEqual([...refused].sort());
    for (const conflict of answer.conflicts) expect(conflict).toMatchObject({ reason: 'no_longer_valid', details: { code: 'URL_REDIRECT_LIMIT_REACHED' } });
    const again = await w.undo(operationId);
    expect(again.restored).toBe(0);
    expect(again.conflicts.map((c) => c.ruleId).sort()).toEqual([...refused].sort());
  }, 60_000);

  it(`does the same for the ${URL_REDIRECT_PATTERNS_PER_CHANNEL} prefix and pattern rules`, async () => {
    const w = world();
    const rows = w.seed(...FIVE.map((day, i) => rule({ source: `/pat-${i}/*`, matchType: 'pattern', target: '/x', createdAt: `${day}T00:00:00Z` })));
    const operationId = await w.bulkDelete(rows.map((row) => row.id));
    w.seed(...fillers(URL_REDIRECT_PATTERNS_PER_CHANNEL - 2, RETAIL, 'pattern'));
    const answer = await w.undo(operationId);
    expect(answer.restored).toBe(2);
    expect(w.find(rows[3]?.id as string)).toBeDefined();
    expect(w.find(rows[1]?.id as string)).toBeDefined();
    expect(answer.conflicts).toHaveLength(3);
  });

  it('counts an all-channels candidate on every channel', async () => {
    const w = world();
    const [shared, local] = w.seed(
      rule({ source: '/shared', target: '/x', channel: null, createdAt: '2026-01-01T00:00:00Z' }),
      rule({ source: '/local', target: '/x', channel: WHOLESALE, createdAt: '2026-01-02T00:00:00Z' }),
    ) as [UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([shared.id, local.id]);
    w.seedAll(fillers(URL_REDIRECT_RULES_PER_CHANNEL - 1, WHOLESALE));
    const answer = await w.undo(operationId);
    expect(w.find(shared.id)).toBeDefined();
    expect(answer.conflicts).toEqual([{ ruleId: local.id, sourceDisplay: '/local', reason: 'no_longer_valid', details: { code: 'URL_REDIRECT_LIMIT_REACHED' } }]);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
// Retry, status over the whole operation, refusals of the operation itself (S1, S2)
// ---------------------------------------------------------------------------------------------

describe('url_redirect.operation.undo — retry and status (213 T118, S1, S2)', () => {
  it('retries only records never restored: a rule restored and deleted again stays deleted, and the operation still reaches reverted', async () => {
    const w = world();
    const [blocked, first, second] = w.seed(rule({ source: '/blocked', target: '/x' }), rule({ source: '/first', target: '/x' }), rule({ source: '/second', target: '/x' })) as [
      UrlRedirectRule,
      UrlRedirectRule,
      UrlRedirectRule,
    ];
    const operationId = await w.bulkDelete([blocked.id, first.id, second.id]);
    const [holder] = w.seed(rule({ source: '/blocked', target: '/holder' })) as [UrlRedirectRule];
    const partial = await w.undo(operationId);
    expect(partial).toMatchObject({ undoStatus: 'partially_reverted', restored: 2 });
    expect(w.operation(operationId).lastConflicts).toEqual(partial.conflicts);

    // `first` is deleted again (a single delete), `second` by another bulk delete.
    await w.asSystem(() => w.bus.run(makeDeleteRuleCommand({ id: first.id })));
    await w.bulkDelete([second.id]);
    // The cause of the conflict is removed.
    await w.asSystem(() => w.bus.run(makeDeleteRuleCommand({ id: holder.id })));

    const retry = await w.undo(operationId);
    expect(retry).toEqual({ operationId, undoStatus: 'reverted', restored: 1, conflicts: [] });
    expect(w.find(blocked.id)).toBeDefined();
    expect(w.find(first.id)).toBeUndefined();
    expect(w.find(second.id)).toBeUndefined();
    expect(w.operation(operationId).lastConflicts).toBeNull();
  });

  it('answers 409 URL_REDIRECT_OPERATION_ALREADY_UNDONE for a reverted operation and records nothing', async () => {
    const w = world();
    const [a] = w.seed(rule({ source: '/once', target: '/x' })) as [UrlRedirectRule];
    const operationId = await w.bulkDelete([a.id]);
    await w.undo(operationId);
    w.audits.length = 0;
    w.events.length = 0;
    await expect(w.undo(operationId)).rejects.toMatchObject({ statusCode: 409, code: 'URL_REDIRECT_OPERATION_ALREADY_UNDONE' });
    expect(w.audits).toHaveLength(0);
    expect(w.events).toHaveLength(0);
  });

  it('answers 404 URL_REDIRECT_OPERATION_NOT_FOUND for an unknown id and for one past its expiry', async () => {
    const w = world();
    const [a] = w.seed(rule({ source: '/expired', target: '/x' })) as [UrlRedirectRule];
    const operationId = await w.bulkDelete([a.id]);
    await expect(w.undo('21300000-0000-4000-8000-0000000118ff')).rejects.toMatchObject({ statusCode: 404, code: 'URL_REDIRECT_OPERATION_NOT_FOUND' });
    w.operation(operationId).expiresAt = new Date(Date.now() - DAY_MS);
    await expect(w.undo(operationId)).rejects.toMatchObject({ statusCode: 404, code: 'URL_REDIRECT_OPERATION_NOT_FOUND' });
    expect(w.find(a.id)).toBeUndefined();
  });

  it('records an attempt that restores nothing, announces nothing and leaves undone_at as it was', async () => {
    const w = world();
    const [a, b] = w.seed(rule({ source: '/nothing-a', target: '/x' }), rule({ source: '/nothing-b', target: '/x' })) as [UrlRedirectRule, UrlRedirectRule];
    const operationId = await w.bulkDelete([a.id, b.id]);
    w.seed(rule({ source: '/nothing-a', target: '/holder' }));
    await w.undo(operationId);
    const undoneAt = w.operation(operationId).undoneAt;
    const undoOperationId = w.operation(operationId).undoOperationId;
    w.audits.length = 0;
    w.events.length = 0;
    const again = await w.undo(operationId);
    expect(again).toMatchObject({ undoStatus: 'partially_reverted', restored: 0 });
    expect(w.audits).toHaveLength(1);
    expect(w.audits[0]).toMatchObject({ stateBefore: { undoStatus: 'partially_reverted' }, stateAfter: { restoredCount: 0, conflictCount: 1 } });
    expect(w.events).toHaveLength(0);
    expect(w.operation(operationId).undoneAt).toBe(undoneAt);
    expect(w.operation(operationId).undoOperationId).toBe(undoOperationId);
  });

  it('ends partially_reverted when every record handed to the restore comes back but the checks refused others, with both kinds of conflict', async () => {
    const w = world();
    const [taken, edited, fine] = w.seed(rule({ source: '/s2-taken', target: '/x' }), rule({ source: '/s2-edited', target: '/x' }), rule({ source: '/s2-fine', target: '/x' })) as [
      UrlRedirectRule,
      UrlRedirectRule,
      UrlRedirectRule,
    ];
    const operationId = await w.bulkDelete([taken.id, edited.id, fine.id]);
    w.seed(rule({ source: '/s2-taken', target: '/holder' }), Object.assign(rule({ id: edited.id, source: '/s2-edited', target: '/since' }), { version: 9 }));
    const answer = await w.undo(operationId);
    expect(answer.undoStatus).toBe('partially_reverted');
    expect(answer.restored).toBe(1);
    expect(answer.conflicts.map((c) => c.reason).sort()).toEqual(['changed_since_operation', 'source_taken']);
    expect((w.operation(operationId).lastConflicts ?? []).map((c) => c.reason).sort()).toEqual(['changed_since_operation', 'source_taken']);
    // A retry is still accepted, and with only refusals left it stays partially reverted.
    const retry = await w.undo(operationId);
    expect(retry).toMatchObject({ undoStatus: 'partially_reverted', restored: 0 });
  });
});
