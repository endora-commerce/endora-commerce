import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RECORD_MERGE_QUEUE, type RecordMergeRecord } from '@endora-commerce/contracts';

import { FORM_EXTENSION_FIXTURE_NAME_MAX } from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { mergeSql } from '../../helpers/organization-merge-conformance.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, FIXTURE, bootOnDeploymentDatabase, setActive, type FixtureServer } from './form-extension-fixture-harness.js';

/**
 * The Organization merge held to a deployment's rule, on the database
 * (`specs/193-admin-form-extensions/` T109, moved from WP-E1's T100; D-300.28,
 * R-26.3, R-26.8).
 *
 * The rule is `form_extension_fixture`'s tightening of `organization.name` to
 * 80 characters, a rule a composed module contributes — which the unit harness
 * of WP-E1 could not give these cases (R-26.8, *Blocked lifecycle tests*).
 *
 *  - **At start.** Choosing the loser's name, which breaks the rule, is refused
 *    `422 FIELD_RULE_VIOLATION` at `organization.merge.start`, before anything
 *    moves: no merge is recorded, neither record is locked or frozen, and no job
 *    is enqueued.
 *  - **Mid-merge.** A merge started while the fixture is off is valid then. The
 *    fixture is switched on before the runner reaches the finalize — the
 *    presence path a deployment has for a rule coming into force — so the
 *    finalize, a rule-check-only writer run in the runner's system scope, refuses
 *    the same value and the merge stops *needs attention* with the survivor
 *    untouched. Switched off again, *resume* finalizes it.
 */

const LONG_NAME = `Merged ${'M'.repeat(FORM_EXTENSION_FIXTURE_NAME_MAX)}`;

let server: FixtureServer;
let h: BackendServerHandle;

const sql = <T = unknown>(statement: string, params: unknown[] = []) => mergeSql<T>(h, statement, params);

/** A live company Organization written straight to its table, under `name`. */
async function company(name: string): Promise<string> {
  const id = randomUUID();
  await sql(
    `insert into "organizations"
       ("id","name","tax_id","status","vat_status","is_personal","registered_address","path",
        "custom_field_values","order_confirmation_emails","created_at","updated_at")
     values (?, ?, ?, 'active', 'vat_payer', false,
             '{"street":"ul. Prosta 1","city":"Łódź","postalCode":"90-001","country":"PL"}'::jsonb,
             ?, '{}'::jsonb, '[]'::jsonb, now(), now())`,
    [id, name, `MG${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`, `/${id}/`],
  );
  return id;
}

const nameOf = async (id: string): Promise<string> =>
  (await sql<Array<{ name: string }>>(`select "name" from "organizations" where "id" = ?`, [id]))[0]!.name;

const startMerge = (survivorId: string, loserId: string) =>
  h.app.inject({
    method: 'POST',
    url: `/api/v1/admin/organizations/${survivorId}/merges`,
    cookies: ADMIN,
    payload: { loserId, acknowledgeIrreversible: true, fieldChoices: { name: 'loser' } },
  });

async function readMerge(mergeId: string): Promise<RecordMergeRecord> {
  const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/organization-merges/${mergeId}`, cookies: ADMIN });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data as RecordMergeRecord;
}

/** The merge queue's keys: a job enqueued is a key more. */
async function queueKeys(): Promise<string[]> {
  return (await h.redis.keys(`*${RECORD_MERGE_QUEUE}*`)).sort();
}

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
}, 180_000);

afterAll(async () => {
  await server?.close();
});

describe('form_extension_fixture — the merge held to its rule (193 T109) [integration]', () => {
  it('refuses a chosen value the rule breaks at start: nothing recorded, frozen or enqueued', async () => {
    await setActive(h, FIXTURE, true);
    const survivorId = await company('Survivor within the rule');
    const loserId = await company(LONG_NAME);
    const queued = await queueKeys();

    const res = await startMerge(survivorId, loserId);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('FIELD_RULE_VIOLATION');
    expect(res.json().error.details).toEqual([expect.objectContaining({ path: 'name', code: 'too_long' })]);

    // Nothing recorded.
    expect(await sql<unknown[]>(`select 1 from "record_merges" where "loser_id" = ? or "survivor_id" = ?`, [loserId, survivorId])).toEqual([]);
    expect(
      await sql<unknown[]>(`select 1 from "record_merge_locks" where "record_id" in (?, ?)`, [loserId, survivorId]),
    ).toEqual([]);
    expect(await sql<unknown[]>(`select 1 from "audit_log_entries" where "object_id" in (?, ?)`, [loserId, survivorId])).toEqual([]);
    // Nothing frozen: the loser is still writable.
    const edit = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/organizations/${loserId}`, cookies: ADMIN, payload: { orderConfirmationEmails: ['still@example.test'] } });
    expect(edit.statusCode, edit.body).toBe(200);
    // Nothing enqueued.
    expect(await queueKeys()).toEqual(queued);
    expect(await nameOf(survivorId)).toBe('Survivor within the rule');
  });

  describe('a rule that comes into force between start and finalize', () => {
    let survivorId: string;
    let loserId: string;
    let merge: RecordMergeRecord;

    beforeAll(async () => {
      await setActive(h, FIXTURE, false);
      survivorId = await company('Survivor before the rule');
      loserId = await company(LONG_NAME);
    });

    afterAll(async () => {
      await setActive(h, FIXTURE, true);
    });

    it('starts while the fixture is off: the choice is valid then', async () => {
      const res = await startMerge(survivorId, loserId);
      expect(res.statusCode, res.body).toBe(202);
      merge = res.json().data as RecordMergeRecord;
      expect(merge.state).toBe('running');
    });

    it('stops needs attention at the finalize once the fixture is switched on, the survivor untouched', async () => {
      await setActive(h, FIXTURE, true);
      await h.recordMergeRuntime.run(merge.id);
      const record = await readMerge(merge.id);
      expect(record.state).toBe('needs_attention');
      expect(record.lastErrorCode).toBe('FIELD_RULE_VIOLATION');
      expect(await nameOf(survivorId)).toBe('Survivor before the rule');
      const [loser] = await sql<Array<{ deleted_at: Date | null }>>(`select "deleted_at" from "organizations" where "id" = ?`, [loserId]);
      expect(loser!.deleted_at).toBeNull();
    });

    it('refuses to complete on resume while the rule still binds', async () => {
      const current = await readMerge(merge.id);
      const resume = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organization-merges/${merge.id}/resume`,
        cookies: ADMIN,
        payload: { expectedVersion: current.version },
      });
      expect(resume.statusCode, resume.body).toBe(200);
      await h.recordMergeRuntime.run(merge.id);
      const record = await readMerge(merge.id);
      expect(record.state).toBe('needs_attention');
      expect(record.lastErrorCode).toBe('FIELD_RULE_VIOLATION');
    });

    it('completes on resume once the fixture is off, with the chosen value', async () => {
      await setActive(h, FIXTURE, false);
      const current = await readMerge(merge.id);
      const resume = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organization-merges/${merge.id}/resume`,
        cookies: ADMIN,
        payload: { expectedVersion: current.version },
      });
      expect(resume.statusCode, resume.body).toBe(200);
      await h.recordMergeRuntime.run(merge.id);
      const record = await readMerge(merge.id);
      expect(record.state).toBe('completed');
      expect(await nameOf(survivorId)).toBe(LONG_NAME);
    });
  });
});
