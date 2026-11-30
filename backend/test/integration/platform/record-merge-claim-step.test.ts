import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import {
  PostgresRecordMergeStore,
  RECORD_MERGE_STEP_STALL_MS,
  type StepRef,
} from '../../../../packages/platform/src/kernel/merge/store.js';

/**
 * Issue #2012 — a record-merge step is claimed once, over a real Postgres
 * (`specs/192-organization-merge/` R-2, data-model §1.2).
 *
 * BullMQ redelivers a job whose lock lapsed while its runner may still be
 * alive, so two runners can reach `claimStep` for one step. The claim locks
 * the merge row, so the second waits for the first to commit; it must then
 * see the step `running` and be refused. A step that finished is never
 * claimed again by a redelivered job, and a step left `running` by a runner
 * that died is recovered only once its claim has stalled.
 *
 * The store forks and commits for real; every row this file writes hangs off
 * a merge it inserted, and the clean-up deletes those merges (the steps
 * cascade).
 */
describe('PostgresRecordMergeStore.claimStep (#2012)', () => {
  let db: TestDb;
  let store: PostgresRecordMergeStore;
  const merges: string[] = [];

  beforeAll(async () => {
    db = await setupTestDb();
    store = new PostgresRecordMergeStore(() => db.orm.em);
  }, 60_000);

  afterEach(async () => {
    if (merges.length > 0) {
      await db.orm.em.fork().execute(`delete from "record_merges" where "id" in (${merges.map(() => '?').join(', ')})`, merges);
      merges.length = 0;
    }
  });

  afterAll(async () => {
    await db.close();
  });

  async function seed(): Promise<StepRef> {
    const mergeId = randomUUID();
    merges.push(mergeId);
    await db.orm.em
      .fork()
      .execute(
        `insert into "record_merges" ("id", "host_type", "survivor_id", "loser_id", "actor_kind") values (?, 'organization', ?, ?, 'system')`,
        [mergeId, randomUUID(), randomUUID()],
      );
    await store.ensureSteps(mergeId, [{ moduleId: 'crm', participationKey: 'crm', phase: 'records', trailing: false }]);
    return { mergeId, moduleId: 'crm', participationKey: 'crm' };
  }

  async function stepState(step: StepRef): Promise<string | undefined> {
    return (await store.load(step.mergeId))?.steps[0]?.state;
  }

  async function ageClaim(step: StepRef, ms: number): Promise<void> {
    await db.orm.em
      .fork()
      .execute(
        `update "record_merge_steps" set "started_at" = now() - (? * interval '1 millisecond') where "merge_id" = ?`,
        [ms, step.mergeId],
      );
  }

  it('concurrent claims on one pending step: exactly one wins', async () => {
    const step = await seed();
    const results = await Promise.all(Array.from({ length: 6 }, () => store.claimStep(step, ['running'])));
    expect(results.filter((result) => result === 'claimed')).toHaveLength(1);
    expect(await stepState(step)).toBe('running');
  });

  it('a job redelivered after the step completed does not claim it again', async () => {
    const step = await seed();
    expect(await store.claimStep(step, ['running'])).toBe('claimed');
    await store.finishStep(step);
    expect(await store.claimStep(step, ['running'])).toBe('done');
    expect(await stepState(step)).toBe('done');
  });

  it('claims a failed and a deferred step, and re-opens a done one only when asked to', async () => {
    const step = await seed();
    await store.failStep(step, { code: 'X', message: 'Error: X' }, false);
    expect(await store.claimStep(step, ['running'])).toBe('claimed');
    await store.deferStep(step, 'module_off');
    expect(await store.claimStep(step, ['running'])).toBe('claimed');
    await store.finishStep(step);
    expect(await store.claimStep(step, ['running'], { reopenDone: true })).toBe('claimed');
    expect(await store.claimStep(step, ['running'], { reopenDone: true })).toBe('held');
  });

  it('a step left running is refused while its claim is live and recovered once it stalled', async () => {
    const step = await seed();
    expect(await store.claimStep(step, ['running'])).toBe('claimed');
    await ageClaim(step, RECORD_MERGE_STEP_STALL_MS - 60_000);
    expect(await store.claimStep(step, ['running'])).toBe('held');
    await ageClaim(step, RECORD_MERGE_STEP_STALL_MS + 60_000);
    const results = await Promise.all([store.claimStep(step, ['running']), store.claimStep(step, ['running'])]);
    expect(results.filter((result) => result === 'claimed')).toHaveLength(1);
  });

  it('a committed batch and a failed attempt renew the claim', async () => {
    const step = await seed();
    await store.claimStep(step, ['running']);
    await ageClaim(step, RECORD_MERGE_STEP_STALL_MS + 60_000);
    await store.recordBatch(step, 3);
    expect(await store.claimStep(step, ['running'])).toBe('held');
    await ageClaim(step, RECORD_MERGE_STEP_STALL_MS + 60_000);
    await store.failAttempt(step, { code: 'X', message: 'Error: X' });
    expect(await store.claimStep(step, ['running'])).toBe('held');
  });

  it('a step stopped because its merge needs attention is released, so the resumed run claims it (#2052)', async () => {
    const step = await seed();
    expect(await store.claimStep(step, ['running'])).toBe('claimed');
    await store.needsAttention(step.mergeId, 'X');
    expect(await store.claimStep(step, ['running'])).toBe('merge-moved-on');
    await store.releaseStep(step);
    expect(await stepState(step)).toBe('pending');
    // What the resume does to the merge row.
    await db.orm.em.fork().execute(`update "record_merges" set "state" = 'running' where "id" = ?`, [step.mergeId]);
    expect(await store.claimStep(step, ['running'])).toBe('claimed');
    await store.finishStep(step);
    await store.releaseStep(step);
    expect(await stepState(step)).toBe('done');
  });
});
