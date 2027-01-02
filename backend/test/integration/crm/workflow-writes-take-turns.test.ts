import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CRM_ADMIN, CRM_API, restoreDefaultCrmWorkflow } from '../../helpers/seed-crm.js';
import type { WorkflowReadService } from '../../../../packages/modules/crm/src/backend/services/workflow-read-service.js';
import { lockCrmWorkflow } from '../../../../packages/modules/crm/src/backend/services/workflow-lock.js';

/**
 * Issue #4020 — writes to the CRM workflow take turns.
 *
 * Every configuration write ends by reading the statuses and the transitions back and refusing
 * a graph that is broken. The two are read one after the other, so another write committed in
 * between — the quote-led defaults, seeded in the background when the mode is switched on — put
 * transitions in front of a status list read too early, and a correct request was refused with
 * 422 `transition_unknown_status`.
 *
 * Two writes at once could also each pass its own check: a status deleted while a transition to it
 * was added left the transition behind, and then every further write was refused.
 */
describe('crm workflow writes take turns', () => {
  let h: BackendServerHandle;

  const call = (method: 'POST' | 'PUT' | 'DELETE', path: string, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url: `${CRM_API}${path}`, cookies: CRM_ADMIN, ...(payload ? { payload } : {}) });

  /** Waits until a statement of this database is blocked by a lock the test holds. */
  const untilSomebodyWaits = async (): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const waiting = (await h
        .em()
        .fork()
        .execute(
          `select pid from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
        )) as Array<{ pid: number }>;
      if (waiting.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the request never came to wait for the other write');
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
  });

  afterAll(async () => {
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('accepts a new status while another write adds a status and a transition to it', async () => {
    let answer: ReturnType<typeof call> | undefined;
    await h
      .em()
      .fork()
      .transactional(async (em) => {
        await lockCrmWorkflow(em);
        // Holds a request that does not take its turn between its two reads.
        await em.execute('lock table "crm_opportunity_status_transitions" in access exclusive mode');
        answer = call('POST', '/statuses', { code: 'shelved', defaultName: 'Shelved', kind: 'open' });
        answer.catch(() => undefined);
        await untilSomebodyWaits();
        await em.execute(
          `insert into "crm_opportunity_statuses"
             ("id", "code", "name", "default_name", "kind", "is_initial", "weight", "color", "created_at", "updated_at")
           values (?, 'seeded', '{}'::jsonb, 'Seeded', 'open', false, 900, '#64748b', now(), now())`,
          [randomUUID()],
        );
        await em.execute(
          `insert into "crm_opportunity_status_transitions" ("id", "from_status_code", "to_status_code", "created_at")
           values (?, 'new', 'seeded', now())`,
          [randomUUID()],
        );
      });
    const response = await answer;
    expect(response?.statusCode, response?.body).toBe(201);
  });

  it('leaves no transition to a status deleted at the same moment', async () => {
    const created = await call('POST', '/statuses', { code: 'passing', defaultName: 'Passing', kind: 'open' });
    expect(created.statusCode, created.body).toBe(201);

    // Each write stops after its own check and before its commit until the other has checked too,
    // so neither sees what the other is about to commit. A write that takes its turn is never
    // joined there by the other, so the wait ends by itself.
    const reads = h.container.resolve<WorkflowReadService>('crmWorkflowReadService');
    const loadGraph = reads.loadGraph.bind(reads);
    let checked = 0;
    let bothChecked = (): void => undefined;
    const both = new Promise<void>((resolve) => {
      bothChecked = resolve;
    });
    const spy = vi.spyOn(reads, 'loadGraph').mockImplementation(async (em) => {
      const graph = await loadGraph(em);
      checked += 1;
      if (checked === 2) bothChecked();
      await Promise.race([both, new Promise((resolve) => setTimeout(resolve, 1_000))]);
      return graph;
    });
    try {
      const [edge, deleted] = await Promise.all([
        call('PUT', '/transitions', { add: [{ fromStatusCode: 'new', toStatusCode: 'passing' }] }),
        call('DELETE', '/statuses/passing'),
      ]);
      expect([200, 422], edge.body).toContain(edge.statusCode);
      expect(deleted.statusCode, deleted.body).toBe(204);
    } finally {
      spy.mockRestore();
    }

    const leftOver = await h.em().fork().execute(
      `select t."from_status_code", t."to_status_code" from "crm_opportunity_status_transitions" t
        where not exists (select 1 from "crm_opportunity_statuses" s where s."code" = t."to_status_code")`,
    );
    expect(leftOver).toEqual([]);
    const next = await call('PUT', '/transitions', { add: [{ fromStatusCode: 'new', toStatusCode: 'proposal' }] });
    expect(next.statusCode, next.body).toBe(200);
  });
});
