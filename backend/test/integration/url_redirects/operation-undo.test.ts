import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { rulesLockHarness, type RulesLockHarness } from './helpers.js';

/**
 * `specs/213-url-redirects/` T118 and T121, the halves that need real transactions (owner ruling
 * OD-1; research R-22 §3; data-model.md §3, §5b):
 *
 * - a restored rule whose stored hash predates owner ruling OD-2 is written with the current hash,
 *   which the table's `check` accepts;
 * - a create on a deleted rule's key, or on a case variant of it on a channel that ignores case,
 *   started while the undo holds its natural-key locks, waits for the undo and is then refused by its
 *   own check; the undo is never rolled back and never meets `23505` (S3). Driven, not raced: the
 *   rules' lock is held on a second connection until the undo is seen waiting for it;
 * - two undos of one operation started together restore each rule once (the row lock);
 * - a rule an import created, bulk-deleted and restored is still that import's to undo, and so is one
 *   a later import changed whose undo put it back; a rule edited since is a conflict;
 * - the daily maintenance deletes expired operations and clears the pre-state of imports older than
 *   180 days, in batches, with no audit entry; such an import can no longer be reverted.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';
const IMPORT = '/api/v1/admin/import/url-redirects';

function naturalKeyHash(salesChannelId: string, sourcePath: string): string {
  return createHash('sha256').update([salesChannelId, '', 'exact', sourcePath, ''].join('\n'), 'utf8').digest('hex');
}

describe('url_redirects undo of a bulk delete, with real transactions (213 T118, T121)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelCode: string;
  let whileHeld: RulesLockHarness['whileHeld'];
  const sql = <T extends object = Record<string, unknown>[]>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute<T>(text, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    ({ whileHeld } = rulesLockHarness(h));
    // Not the default channel, whose setting another suite toggles; its own setting cleared to the default (off).
    const channels = await h.em().find(SalesChannel, { systemDefault: false }, { orderBy: { code: 'asc' } });
    const channel = channels[0] ?? (await h.em().findOneOrFail(SalesChannel, { systemDefault: true }));
    channelId = channel.id;
    channelCode = channel.code;
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channel.code}`, cookies: ADMIN });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = (source: string, target = '/to') =>
    h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: target } },
    });

  const created = async (source: string, target = '/to'): Promise<string> => {
    const res = await create(source, target);
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  const deleteInBulk = async (ids: string[]): Promise<string> => {
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids, action: 'delete' } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { operationId: string } }).data.operationId;
  };

  const undo = (operationId: string) => h.app.inject({ method: 'POST', url: `${BASE}/operations/${operationId}/undo`, cookies: ADMIN });

  it('restores a rule whose stored hash predates OD-2 with the current hash, which the table accepts', async () => {
    const tag = randomUUID().slice(0, 8);
    const source = `/Stale-${tag}`;
    const id = await created(source);
    const operationId = await deleteInBulk([id]);
    // As a revert state written before the natural key kept the source's case would hold it.
    await sql(
      `update url_redirect_operations
          set revert_state = jsonb_set(revert_state, '{0,before,row,naturalKeyHash}', to_jsonb(?::text))
        where id = ?`,
      [naturalKeyHash(channelId, source.toLowerCase()), operationId],
    );
    const res = await undo(operationId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ undoStatus: 'reverted', restored: 1 });
    const rows = await sql<Array<{ natural_key_hash: string; version: number }>>(`select natural_key_hash, version from url_redirect_rules where id = ?`, [id]);
    expect(rows).toEqual([{ natural_key_hash: naturalKeyHash(channelId, source), version: 2 }]);
  });

  it('makes a create on a deleted rule\'s key, started while the undo holds its locks, wait and then refuses it (S3)', async () => {
    const tag = randomUUID().slice(0, 8);
    const id = await created(`/held-${tag}`);
    const operationId = await deleteInBulk([id]);
    let raced: Promise<Awaited<ReturnType<typeof create>>> | undefined;
    const answer = await whileHeld(
      async () => undefined,
      () => undo(operationId),
      async () => {
        raced = create(`/held-${tag}`, '/raced');
        // The create's own Command now waits for the undo's natural-key lock.
        await new Promise((resolve) => setTimeout(resolve, 500));
      },
    );
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json().data).toMatchObject({ undoStatus: 'reverted', restored: 1 });
    const refused = await (raced as Promise<Awaited<ReturnType<typeof create>>>);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.code).toBe('URL_REDIRECT_SOURCE_TAKEN');
    const rows = await sql<Array<{ id: string }>>(`select id from url_redirect_rules where source_path = ?`, [`/held-${tag}`]);
    expect(rows.map((r) => r.id)).toEqual([id]);
  });

  it('makes a case-variant create on a channel that ignores case wait for the undo and then refuses it (S3, OD-2)', async () => {
    const tag = randomUUID().slice(0, 8);
    const id = await created(`/Held-${tag}`);
    const operationId = await deleteInBulk([id]);
    let raced: Promise<Awaited<ReturnType<typeof create>>> | undefined;
    const answer = await whileHeld(
      async () => undefined,
      () => undo(operationId),
      async () => {
        raced = create(`/held-${tag}`, '/raced');
        await new Promise((resolve) => setTimeout(resolve, 500));
      },
    );
    expect(answer.statusCode, answer.body).toBe(200);
    const refused = await (raced as Promise<Awaited<ReturnType<typeof create>>>);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().error.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
    const rows = await sql<Array<{ id: string }>>(`select id from url_redirect_rules where lower(source_path) = ?`, [`/held-${tag}`]);
    expect(rows.map((r) => r.id)).toEqual([id]);
  });

  it('restores each rule once when two undos of one operation start together (the row lock)', async () => {
    const tag = randomUUID().slice(0, 8);
    const ids = [await created(`/twice-1-${tag}`), await created(`/twice-2-${tag}`), await created(`/twice-3-${tag}`)];
    const operationId = await deleteInBulk(ids);
    const answers = await Promise.all([undo(operationId), undo(operationId)]);
    const statuses = answers.map((a) => a.statusCode).sort();
    expect(statuses, answers.map((a) => a.body).join('\n')).toEqual([200, 409]);
    expect(answers.find((a) => a.statusCode === 409)?.json().error.code).toBe('URL_REDIRECT_OPERATION_ALREADY_UNDONE');
    const rows = await sql<Array<{ n: number }>>(`select count(*)::int as n from url_redirect_rules where id in (?, ?, ?)`, ids);
    expect(rows[0]?.n).toBe(3);
  });

  describe('an import whose rules another undo put back (FR-031)', () => {
    const importRule = async (source: string, target: string): Promise<string> => {
      const applied = await h.app.inject({
        method: 'POST',
        url: `${IMPORT}?fileName=undo.csv`,
        headers: { 'content-type': 'text/csv' },
        cookies: ADMIN,
        payload: `channel,source,target_type,target\n${channelCode},${source},path,${target}\n`,
      });
      expect(applied.statusCode, applied.body).toBe(200);
      return (applied.json() as { data: { importId: string } }).data.importId;
    };
    const revertImport = async (importId: string) => {
      const res = await h.app.inject({ method: 'POST', url: `${BASE}/imports/${importId}/revert`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: unknown }).data;
    };
    const ruleIdOf = async (source: string) =>
      (await sql<Array<{ id: string }>>(`select id from url_redirect_rules where source_path = ?`, [source]))[0]?.id;

    it('is undone completely after an undone bulk deletion', async () => {
      const source = `/imported-${randomUUID().slice(0, 8)}`;
      const importId = await importRule(source, '/to');
      const operationId = await deleteInBulk([(await ruleIdOf(source)) as string]);
      expect((await undo(operationId)).statusCode).toBe(200);
      expect(await revertImport(importId)).toEqual({ reverted: 1, conflicts: [] });
      expect(await ruleIdOf(source)).toBeUndefined();
    });

    it('is undone completely after a later import was undone, and not before', async () => {
      const source = `/imported-${randomUUID().slice(0, 8)}`;
      const first = await importRule(source, '/first');
      const second = await importRule(source, '/second');
      expect(await revertImport(second)).toEqual({ reverted: 1, conflicts: [] });
      expect(await revertImport(first)).toEqual({ reverted: 1, conflicts: [] });
      expect(await ruleIdOf(source)).toBeUndefined();

      const kept = `/imported-${randomUUID().slice(0, 8)}`;
      const earlier = await importRule(kept, '/first');
      await importRule(kept, '/second');
      expect(await revertImport(earlier)).toEqual({
        reverted: 0,
        conflicts: [{ ruleId: await ruleIdOf(kept), sourceDisplay: kept, reason: 'changed_since_operation' }],
      });
    });
  });

  it('deletes expired operations and clears the pre-state of imports older than 180 days, in batches, with no audit entry (T121)', async () => {
    const tag = randomUUID().slice(0, 8);
    const kept = randomUUID();
    await sql(
      `insert into url_redirect_operations (id, kind, rule_count, revert_state, expires_at, created_at)
       select gen_random_uuid(), 'bulk_delete', 1, '[]', now() - interval '1 day', now() - interval '181 days' from generate_series(1, 1201)`,
    );
    await sql(
      `insert into url_redirect_operations (id, kind, rule_count, revert_state, expires_at, created_at)
       values (?, 'bulk_delete', 1, '[]', now() + interval '1 day', now() - interval '179 days')`,
      [kept],
    );
    const oldImport = randomUUID();
    const youngImport = randomUUID();
    await sql(
      `insert into url_redirect_imports (id, file_name, created_count, updated_count, deleted_count, unchanged_count, pre_state, created_at)
       values (?, ?, 3, 1, 0, 0, '{"records":[]}', now() - interval '181 days'), (?, ?, 2, 0, 0, 0, '{"records":[]}', now() - interval '179 days')`,
      [oldImport, `old-${tag}.csv`, youngImport, `young-${tag}.csv`],
    );
    const auditsBefore = await h.em().fork().count(AuditLogEntry, {});

    const maintenance = h.container.resolve<{ expireOperations(): Promise<number>; clearImportPreStates(): Promise<number> }>('urlRedirectMaintenanceService');
    expect(await maintenance.expireOperations()).toBeGreaterThanOrEqual(1201);
    expect(await maintenance.clearImportPreStates()).toBeGreaterThanOrEqual(1);

    const left = await sql<Array<{ n: number }>>(`select count(*)::int as n from url_redirect_operations where expires_at < now()`);
    expect(left[0]?.n).toBe(0);
    expect(await sql(`select id from url_redirect_operations where id = ?`, [kept])).toHaveLength(1);
    const imports = await sql<Array<{ id: string; pre_state: unknown; created_count: number }>>(
      `select id, pre_state, created_count from url_redirect_imports where id in (?, ?) order by created_at`,
      [oldImport, youngImport],
    );
    expect(imports).toEqual([
      { id: oldImport, pre_state: null, created_count: 3 },
      { id: youngImport, pre_state: { records: [] }, created_count: 2 },
    ]);
    expect(await h.em().fork().count(AuditLogEntry, {})).toBe(auditsBefore);

    const listed = await h.app.inject({ method: 'GET', url: `${BASE}/imports`, cookies: ADMIN });
    expect((listed.json() as { data: Array<{ id: string; revertible: boolean }> }).data.find((i) => i.id === oldImport)?.revertible).toBe(false);
    const revert = await h.app.inject({ method: 'POST', url: `${BASE}/imports/${oldImport}/revert`, cookies: ADMIN });
    expect(revert.statusCode).toBe(409);
    expect(revert.json().error.code).toBe('URL_REDIRECT_IMPORT_NOT_REVERTIBLE');
  }, 60_000);
});
