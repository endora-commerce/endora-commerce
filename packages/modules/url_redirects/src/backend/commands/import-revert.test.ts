import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { UrlRedirectImport } from '../entities/url-redirect-import.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { naturalKeyHash } from '../services/natural-key.js';
import type { NormalizedRule } from '../services/rule-validator.js';
import { makeImportRulesCommand, makeRevertImportCommand } from './import.commands.js';

/**
 * `specs/213-url-redirects/` T076 (US2 scenario 8; research R-16) — `url_redirect.import.revert`
 * on the real Command Bus with a recording audit port and an in-memory entity manager: the
 * import's created rules are deleted, its updated and deleted rules restored from
 * `url_redirect_imports.pre_state`, and a rule whose `version` moved since is a conflict, left as
 * it is. A rule whose only change since is its **hit counter** — written by a raw update that
 * leaves `version` alone (data-model §1) — is not a conflict (review 6). A second revert, or one
 * after the pre-state was purged, is `409 URL_REDIRECT_IMPORT_NOT_REVERTIBLE`.
 */

const CHANNEL = '21300000-0000-4000-8000-0000000076c1';
const IMPORT_ID = '21300000-0000-4000-8000-0000000076a1';
const NEW_1 = '21300000-0000-4000-8000-000000007601';
const NEW_2 = '21300000-0000-4000-8000-000000007602';
const UPDATED = '21300000-0000-4000-8000-000000007603';
const DELETED = '21300000-0000-4000-8000-000000007604';

function normalized(source: string, target: string): NormalizedRule {
  return {
    salesChannelId: CHANNEL,
    languageCode: null,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceQuery: null,
    sourceQueryKey: '',
    sourceDisplay: source,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    targetKind: 'path',
    targetPath: target,
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    note: null,
    naturalKeyHash: naturalKeyHash({ salesChannelId: CHANNEL, languageCode: null, matchType: 'exact', sourcePath: source, sourceQueryKey: '' }),
  };
}

function stored(id: string, source: string, target: string): UrlRedirectRule {
  return Object.assign(new UrlRedirectRule(), {
    ...normalized(source, target),
    id,
    origin: 'manual',
    importId: null,
    hitCount: '7',
    lastHitAt: new Date('2026-12-10T00:00:00Z'),
    version: 1,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  });
}

function harness() {
  const rules: UrlRedirectRule[] = [stored(UPDATED, '/kept', '/kept-old'), stored(DELETED, '/dropped', '/dropped-target')];
  const imports: UrlRedirectImport[] = [];
  const tableOf = (row: object): object[] => (row instanceof UrlRedirectImport ? imports : rules);
  const tableFor = (entity: unknown): object[] => (entity === UrlRedirectImport ? imports : rules);
  const pending: Array<{ row: object; kind: 'persist' | 'remove' }> = [];
  const matches = (candidate: object, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
      const actual = (candidate as Record<string, unknown>)[key];
      if (value !== null && typeof value === 'object' && '$in' in (value as Record<string, unknown>)) {
        return ((value as { $in: unknown[] }).$in).includes(actual);
      }
      return (actual ?? null) === (value ?? null);
    });
  const em = {
    async findOne(entity: unknown, where: Record<string, unknown>) {
      return tableFor(entity).find((row) => matches(row, where)) ?? null;
    },
    async find(entity: unknown, where: Record<string, unknown> = {}) {
      return tableFor(entity).filter((row) => matches(row, where));
    },
    create(entity: new () => object, data: Record<string, unknown>) {
      return Object.assign(new entity(), data);
    },
    persist(row: object) {
      if (!tableOf(row).includes(row)) pending.push({ row, kind: 'persist' });
      return em;
    },
    remove(row: object) {
      pending.push({ row, kind: 'remove' });
      return em;
    },
    async flush() {
      for (const { row, kind } of pending.splice(0)) {
        const table = tableOf(row);
        if (kind === 'persist') {
          if (!table.includes(row)) table.push(row);
        } else if (table.includes(row)) table.splice(table.indexOf(row), 1);
      }
    },
    async insertMany(entity: unknown, data: object[]) {
      tableFor(entity).push(...data);
    },
    async execute() {
      return [];
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const audits: Array<Record<string, unknown>> = [];
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('a revert wrote its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const events: unknown[] = [];
  const eventBus = new EventBus<Record<string, EventBase>>();
  eventBus.on('url_redirects.rules.changed.v1', (payload) => {
    events.push(payload);
  });
  const bus = new CommandBus({ em: { fork: () => em } } as unknown as MikroORM, audit, eventBus);
  const byId = (id: string) => rules.find((rule) => rule.id === id);
  return { rules, imports, audits, events, bus, byId };
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('url_redirects unit test: import revert', fn);

/** Runs the import the revert undoes: two rules created, one updated, one deleted. */
async function imported(h: ReturnType<typeof harness>, fileName = 'map.csv') {
  await asSystem(() =>
    h.bus.run(
      makeImportRulesCommand({
        importId: IMPORT_ID,
        fileName,
        creates: [
          { id: NEW_1, rule: normalized('/new-1', '/target-1') },
          { id: NEW_2, rule: normalized('/new-2', '/target-2') },
        ],
        updates: [{ id: UPDATED, expectedVersion: 1, rule: normalized('/kept', '/kept-new') }],
        deletes: [{ id: DELETED, expectedVersion: 1 }],
        rewrites: [],
        unchanged: 3,
      }),
    ),
  );
  h.audits.length = 0;
  h.events.length = 0;
}

const revert = (h: ReturnType<typeof harness>) => asSystem(() => h.bus.run(makeRevertImportCommand({ importId: IMPORT_ID })));

describe('url_redirect.import (213 T076, the state a revert reads)', () => {
  it('stamps the created and updated rules with the import, and keeps the pre-state of every rule it touched', async () => {
    const h = harness();
    await imported(h);
    expect(h.byId(NEW_1)).toMatchObject({ origin: 'import', importId: IMPORT_ID, version: 1 });
    expect(h.byId(UPDATED)).toMatchObject({ origin: 'manual', importId: IMPORT_ID, targetPath: '/kept-new', version: 2 });
    expect(h.byId(DELETED)).toBeUndefined();
    expect(h.imports[0]).toMatchObject({ id: IMPORT_ID, createdCount: 2, updatedCount: 1, deletedCount: 1, unchangedCount: 3 });
  });

  it.each([
    ['only wide characters', '😀'.repeat(255), '😀'.repeat(255)],
    ['a wide character at the limit', 'a'.repeat(254) + '😀b', 'a'.repeat(254) + '😀'],
  ])('keeps 255 characters of the file name, as the request counts them, and never half of one: %s', async (_case, given, kept) => {
    const h = harness();
    await imported(h, given);
    expect(h.imports[0]?.fileName).toBe(kept);
  });
});

describe('url_redirect.import.revert (213 T076)', () => {
  it('deletes the created rules, restores the updated and deleted ones, and records one entry', async () => {
    const h = harness();
    await imported(h);
    const result = await revert(h);
    expect(result).toEqual({ reverted: 4, conflicts: [] });
    expect(h.byId(NEW_1)).toBeUndefined();
    expect(h.byId(NEW_2)).toBeUndefined();
    expect(h.byId(UPDATED)).toMatchObject({ targetPath: '/kept-old', importId: null, version: 3 });
    // Re-created as it was: its creation time and hit counts kept.
    expect(h.byId(DELETED)).toMatchObject({ targetPath: '/dropped-target', hitCount: '7', createdAt: new Date('2026-12-01T00:00:00Z') });
    expect(h.imports[0]?.revertedAt).toBeInstanceOf(Date);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'url_redirect.import.revert',
      objectType: 'url_redirect_import',
      objectId: IMPORT_ID,
      stateBefore: { importId: IMPORT_ID, revertedAt: null },
      stateAfter: { importId: IMPORT_ID, reverted: 4, conflicts: [] },
    });
    expect(h.events).toHaveLength(1);
  });

  it('lists the rules whose version moved since as conflicts and leaves them as they are', async () => {
    const h = harness();
    await imported(h);
    const edited = h.byId(NEW_1) as UrlRedirectRule;
    edited.targetPath = '/edited';
    edited.version += 1;
    const updated = h.byId(UPDATED) as UrlRedirectRule;
    updated.targetPath = '/edited-too';
    updated.version += 1;
    const result = await revert(h);
    expect(result.reverted).toBe(2);
    expect(result.conflicts).toEqual(
      expect.arrayContaining([
        { ruleId: NEW_1, sourceDisplay: '/new-1', reason: 'changed_since_operation' },
        { ruleId: UPDATED, sourceDisplay: '/kept', reason: 'changed_since_operation' },
      ]),
    );
    expect(result.conflicts).toHaveLength(2);
    // The entry names the rules by id alone.
    expect(h.audits[0]?.['stateAfter']).toMatchObject({
      conflicts: expect.arrayContaining([{ ruleId: NEW_1, reason: 'changed_since_operation' }]) as unknown,
    });
    expect(h.byId(NEW_1)).toMatchObject({ targetPath: '/edited' });
    expect(h.byId(UPDATED)).toMatchObject({ targetPath: '/edited-too' });
    expect(h.byId(NEW_2)).toBeUndefined();
    expect(h.byId(DELETED)).toBeDefined();
  });

  it('does not take a rule whose only change since is its hit counter for a conflict (review 6)', async () => {
    const h = harness();
    await imported(h);
    for (const id of [NEW_1, UPDATED]) {
      const rule = h.byId(id) as UrlRedirectRule;
      // What the maintenance flush writes: the counters, never `version` or `updated_at`.
      rule.hitCount = '42';
      rule.lastHitAt = new Date('2026-12-19T08:00:00Z');
    }
    const result = await revert(h);
    expect(result).toEqual({ reverted: 4, conflicts: [] });
    expect(h.byId(NEW_1)).toBeUndefined();
    expect(h.byId(UPDATED)).toMatchObject({ targetPath: '/kept-old' });
  });

  describe('after a later import was undone', () => {
    const LATER = '21300000-0000-4000-8000-0000000076a2';
    const undoLater = (h: ReturnType<typeof harness>) => asSystem(() => h.bus.run(makeRevertImportCommand({ importId: LATER })));

    /** A second import that changes a rule the first created and one it changed, and deletes another. */
    async function importedAgain(h: ReturnType<typeof harness>) {
      await imported(h);
      await asSystem(() =>
        h.bus.run(
          makeImportRulesCommand({
            importId: LATER,
            fileName: 'later.csv',
            creates: [],
            updates: [
              { id: NEW_1, expectedVersion: 1, rule: normalized('/new-1', '/later') },
              { id: UPDATED, expectedVersion: 2, rule: normalized('/kept', '/later') },
            ],
            deletes: [{ id: NEW_2, expectedVersion: 1 }],
            rewrites: [],
            unchanged: 0,
          }),
        ),
      );
    }

    it('undoes the first import completely', async () => {
      const h = harness();
      await importedAgain(h);
      expect(await undoLater(h)).toEqual({ reverted: 3, conflicts: [] });
      expect(await revert(h)).toEqual({ reverted: 4, conflicts: [] });
      expect(h.byId(NEW_1)).toBeUndefined();
      expect(h.byId(NEW_2)).toBeUndefined();
      expect(h.byId(UPDATED)).toMatchObject({ targetPath: '/kept-old', importId: null });
    });

    it('leaves the rules of an import that is not undone, and one edited after the undo', async () => {
      const still = harness();
      await importedAgain(still);
      expect((await revert(still)).conflicts.map((c) => c.ruleId).sort()).toEqual([NEW_1, UPDATED]);

      const edited = harness();
      await importedAgain(edited);
      await undoLater(edited);
      const rule = edited.byId(UPDATED) as UrlRedirectRule;
      rule.note = 'checked by hand';
      rule.version += 1;
      expect((await revert(edited)).conflicts.map((c) => c.ruleId)).toEqual([UPDATED]);
      expect(rule).toMatchObject({ targetPath: '/kept-new', note: 'checked by hand' });
    });

    it('keeps to the version for an import stored without the content', async () => {
      const h = harness();
      await importedAgain(h);
      await undoLater(h);
      const kept = h.imports.find((row) => row.id === IMPORT_ID)?.preState as { records: Array<{ after: Record<string, unknown> }> };
      for (const rec of kept.records) delete rec.after['content'];
      expect((await revert(h)).conflicts.map((c) => c.ruleId).sort()).toEqual([NEW_1, NEW_2, UPDATED]);
    });
  });

  it('refuses a second revert with URL_REDIRECT_IMPORT_NOT_REVERTIBLE, recording nothing', async () => {
    const h = harness();
    await imported(h);
    await revert(h);
    h.audits.length = 0;
    await expect(revert(h)).rejects.toMatchObject({ statusCode: 409, code: 'URL_REDIRECT_IMPORT_NOT_REVERTIBLE' });
    expect(h.audits).toHaveLength(0);
  });

  it('refuses a revert once the pre-state is purged', async () => {
    const h = harness();
    await imported(h);
    (h.imports[0] as UrlRedirectImport).preState = null;
    await expect(revert(h)).rejects.toMatchObject({ statusCode: 409, code: 'URL_REDIRECT_IMPORT_NOT_REVERTIBLE' });
  });

  it('answers 404 for an import that does not exist', async () => {
    const h = harness();
    await expect(revert(h)).rejects.toMatchObject({ statusCode: 404 });
  });
});
