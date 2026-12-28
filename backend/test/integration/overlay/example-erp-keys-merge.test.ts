import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRecordMergeRuntime } from '@endora-commerce/platform/composition';

import {
  EXAMPLE_ERP_KEY_KEPT,
  EXAMPLE_ERP_KEYS_MERGE_KEY,
  EXAMPLE_ERP_KEYS_MERGE_REASSIGN_ACTION,
} from '../../../src/apps/example/modules/example_erp_keys/merge.js';
import { deploymentDatabase, type DeploymentDatabase } from '../../helpers/deployment-database.js';
import {
  composedOrganizationParticipant,
  expectComposedOrganizationParticipant,
  insertOrganizationPair,
  mergeSql,
  seedRows,
} from '../../helpers/organization-merge-conformance.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `example_erp_keys` in an Organization merge (`specs/192-organization-merge/`
 * FR-045, disposition `survivor_wins_fill_gaps`). A key names one Organization
 * in the ERP and is unique across the shop:
 *
 *  - a survivor with no key inherits the loser's (the same row, re-pointed);
 *  - a survivor with a key keeps it, and the loser's stays on the archived
 *    loser, listed in the preview for the integrator to reconcile in the ERP.
 *
 * As `example-erp-keys.test.ts` sets out, the server runs on the deployment's
 * own database: the run's bare-core database has no such table.
 */
const DEPLOYMENT = 'example';
const MODULE_ID = 'example_erp_keys';
const TABLE = 'example_erp_keys_organization_keys';

let database: DeploymentDatabase;
let h: BackendServerHandle;
const restore: Record<string, string | undefined> = {};

const keyRow = (organizationId: string, erpKey: string) =>
  [`insert into "${TABLE}" ("organization_id", "erp_key", "created_at") values (?, ?, now())`, [organizationId, erpKey]] as const;
const uniqueKey = (): string => `ERP-${randomUUID().slice(0, 12).toUpperCase()}`;

beforeAll(async () => {
  database = await deploymentDatabase(DEPLOYMENT);
  for (const name of ['DEPLOYMENT', 'DATABASE_URL']) restore[name] = process.env[name];
  process.env['DEPLOYMENT'] = DEPLOYMENT;
  process.env['DATABASE_URL'] = database.url;
  h = await setupBackendServer({ deployment: DEPLOYMENT });
}, 180_000);

afterAll(async () => {
  if (h) await teardownBackendServer(h);
  for (const [name, value] of Object.entries(restore)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await database?.drop();
});

describe('example_erp_keys — Organization merge participant [integration]', () => {
  it('moves the loser’s key to a survivor that has none, auditing the step and not the key', async () => {
    const loserKey = uniqueKey();
    const outcome = await expectComposedOrganizationParticipant(h, {
      moduleId: MODULE_ID,
      key: EXAMPLE_ERP_KEYS_MERGE_KEY,
      action: EXAMPLE_ERP_KEYS_MERGE_REASSIGN_ACTION,
      seed: ({ loserId }) => seedRows(h, [keyRow(loserId, loserKey)]),
      snapshot: ({ survivorId, loserId }) =>
        mergeSql(h, `select "organization_id", "erp_key" from "${TABLE}" where "organization_id" in (?, ?) order by "organization_id"`, [
          survivorId,
          loserId,
        ]),
      failOn: { table: TABLE, on: 'UPDATE', when: (loserId) => `OLD."organization_id" = '${loserId}'` },
    });

    expect(outcome.moved).toBe(1);
    const rows = await mergeSql<Array<{ organization_id: string }>>(h, `select "organization_id" from "${TABLE}" where "erp_key" = ?`, [loserKey]);
    expect(rows.map((row) => row.organization_id)).toEqual([outcome.survivorId]);
    const audit = await mergeSql<Array<{ state_after: unknown }>>(
      h,
      `select "state_after" from "audit_log_entries" where "action" = ? and "state_after" ->> 'mergeId' = ?`,
      [EXAMPLE_ERP_KEYS_MERGE_REASSIGN_ACTION, outcome.mergeId],
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(loserKey);
  });

  it('keeps the survivor’s key, leaves the loser’s on the archived loser, and lists it in the preview', async () => {
    const participant = composedOrganizationParticipant(h, MODULE_ID, EXAMPLE_ERP_KEYS_MERGE_KEY);
    const { survivorId, loserId } = await insertOrganizationPair(h);
    const survivorKey = uniqueKey();
    const loserKey = uniqueKey();
    await seedRows(h, [keyRow(survivorId, survivorKey), keyRow(loserId, loserKey)]);

    const preview = await participant.preview({ hostType: 'organization', survivorId, loserId, hostContext: {} });
    expect(preview.counts).toEqual({ 'ExampleErpOrganizationKey.organizationId': 0 });
    expect(preview.warnings).toEqual([{ code: EXAMPLE_ERP_KEY_KEPT, details: { loserId } }]);

    const mergeId = randomUUID();
    const { moved } = await participant.applyBatch({ hostType: 'organization', survivorId, loserId, mergeId, batchSize: 100, hostContext: {} });
    expect(moved).toBe(0);

    const rows = await mergeSql<Array<{ organization_id: string; erp_key: string }>>(
      h,
      `select "organization_id", "erp_key" from "${TABLE}" where "organization_id" in (?, ?) order by "erp_key"`,
      [survivorId, loserId],
    );
    expect(new Map(rows.map((row) => [row.organization_id, row.erp_key]))).toEqual(
      new Map([
        [survivorId, survivorKey],
        [loserId, loserKey],
      ]),
    );
    // A step that moved nothing writes no audit entry.
    const audit = await mergeSql<unknown[]>(h, `select 1 from "audit_log_entries" where "state_after" ->> 'mergeId' = ?`, [mergeId]);
    expect(audit).toHaveLength(0);
  });

  it('previews nothing for a loser without a key', async () => {
    const participant = composedOrganizationParticipant(h, MODULE_ID, EXAMPLE_ERP_KEYS_MERGE_KEY);
    const { survivorId, loserId } = await insertOrganizationPair(h);
    const preview = await participant.preview({ hostType: 'organization', survivorId, loserId, hostContext: {} });
    expect(preview).toEqual({ counts: { 'ExampleErpOrganizationKey.organizationId': 0 }, conflicts: [], warnings: [], refusals: [] });
  });
});

/**
 * Issue #1984 — the start is held to an overlay module's tables too. What
 * attributes them is the module that registered the entity: an overlay module
 * is not a package, so the entity's path names nobody.
 */
describe('an overlay table in the check a merge start is held to [integration]', () => {
  const noLog = { info: () => {}, warn: () => {}, error: () => {} };
  const adminCookies = { b2b_session: 'stub-admin-session' };

  it('leaves a row already on an archived loser where it is', async () => {
    const { survivorId, loserId } = await insertOrganizationPair(h);
    const start = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${survivorId}/merges`,
      cookies: adminCookies,
      payload: { loserId, acknowledgeIrreversible: true },
    });
    expect(start.statusCode, start.body).toBe(202);
    const mergeId = (start.json() as { data: { id: string } }).data.id;
    await h.recordMergeRuntime.run(mergeId);
    // The row an earlier merge left behind, before the module declared anything.
    const left = uniqueKey();
    await seedRows(h, [keyRow(loserId, left)]);

    expect(await h.recordMergeRuntime.catchUp()).not.toContain(mergeId);
    await h.recordMergeRuntime.run(mergeId);

    // The query the upgrade note gives finds it, and nothing has moved it.
    const rows = await mergeSql<Array<{ organization_id: string; merged_into_organization_id: string }>>(
      h,
      `select t."organization_id", o."merged_into_organization_id" from "${TABLE}" t
         join "organizations" o on o."id" = t."organization_id" where o."merged_into_organization_id" is not null and t."erp_key" = ?`,
      [left],
    );
    expect(rows).toEqual([{ organization_id: loserId, merged_into_organization_id: survivorId }]);
  });

  it('finds every reference of the deployment declared', () => {
    expect(h.recordMergeRuntime.coverage().findings).toEqual([]);
  });

  // Last in the file: a second runtime takes over the process's reference guard.
  it('refuses the start when the module declares nothing, naming the module, the entity and the property', async () => {
    const composed = h.recordMergeRuntime.registry;
    const undeclared = new Proxy(composed, {
      get(target, name) {
        if (name === 'allDeclarations') return () => target.allDeclarations().filter((one) => one.moduleId !== MODULE_ID);
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    let present = true;
    const runtime = createRecordMergeRuntime({
      orm: h.orm,
      emFactory: h.em,
      registry: undeclared,
      isPresent: (moduleId) => moduleId !== MODULE_ID || present,
      log: noLog,
    });
    const { survivorId, loserId } = await insertOrganizationPair(h);
    const refusals = async () => (await runtime.service.preview('organization', survivorId, loserId)).refusals;
    expect(await refusals()).toEqual([
      {
        code: 'RECORD_MERGE_PARTICIPATION_INCOMPLETE',
        details: {
          modules: [MODULE_ID],
          references: [{ module: MODULE_ID, entity: 'ExampleErpOrganizationKey', property: 'organizationId' }],
        },
      },
    ]);
    present = false;
    expect(await refusals()).toEqual([]);
  });
});
