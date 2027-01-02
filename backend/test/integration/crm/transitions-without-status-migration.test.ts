import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Migration20270102T094533CrmRemoveTransitionsWithoutStatus } from '@endora-commerce/mod-crm/migrations';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CRM_ADMIN, CRM_API, restoreDefaultCrmWorkflow } from '../../helpers/seed-crm.js';

/**
 * Issue #4020 — a transition left behind by a deleted status makes every change to the workflow
 * fail. The upgrade removes such transitions and no other. The statement comes from the migration
 * class, so a change to the rule shows up here.
 */
describe('crm — the upgrade removes transitions without a status', () => {
  let h: BackendServerHandle;

  const edges = async (): Promise<string[]> =>
    (
      (await h
        .em()
        .fork()
        .execute(
          'select "from_status_code" || \'>\' || "to_status_code" as "edge" from "crm_opportunity_status_transitions" order by 1',
        )) as Array<{ edge: string }>
    ).map((row) => row.edge);

  const addEdge = (from: string, to: string) =>
    h
      .em()
      .fork()
      .execute(
        `insert into "crm_opportunity_status_transitions" ("id", "from_status_code", "to_status_code", "created_at")
         values (?, ?, ?, now())`,
        [randomUUID(), from, to],
      );

  const allow = () =>
    h.app.inject({
      method: 'PUT',
      url: `${CRM_API}/transitions`,
      cookies: CRM_ADMIN,
      payload: { add: [{ fromStatusCode: 'new', toStatusCode: 'proposal' }] },
    });

  async function migrate(): Promise<void> {
    const em = h.em().fork();
    const migration = new Migration20270102T094533CrmRemoveTransitionsWithoutStatus(em.getDriver(), em.config);
    await migration.up();
    for (const query of migration.getQueries()) await em.execute(String(query));
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
  });

  afterAll(async () => {
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('removes those whose source or target is gone, keeps every sound one, and the workflow can change again', async () => {
    const sound = await edges();
    expect(sound.length).toBeGreaterThan(0);
    await addEdge('new', 'deleted_target');
    await addEdge('deleted_source', 'qualified');
    const refused = await allow();
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().error.details.rule).toBe('transition_unknown_status');

    await migrate();
    await migrate();

    expect(await edges()).toEqual(sound);
    const accepted = await allow();
    expect(accepted.statusCode, accepted.body).toBe(200);
  });
});
