import { describe, expect, it } from 'vitest';
import { MemoryRecordMergeStore } from './memory-store.js';
import { RECORD_MERGE_STEP_STALL_MS, type StepRef } from './store.js';

/**
 * Issue #2012 — a step is claimed once (`specs/192-organization-merge/`
 * R-2, data-model §1.2). The in-memory store keeps the Postgres store's claim
 * rule; `backend/test/integration/platform/record-merge-claim-step.test.ts`
 * proves the same rule over a real database.
 */

const MERGE = '00000000-0000-4000-8000-00000000b001';
const STEP: StepRef = { mergeId: MERGE, moduleId: 'crm', participationKey: 'crm' };

function storeWithStep(clock = { now: 1_000_000 }): MemoryRecordMergeStore {
  const store = new MemoryRecordMergeStore({ now: () => clock.now });
  store.seedMerge({
    id: MERGE,
    hostType: 'organization',
    survivorId: '00000000-0000-4000-8000-00000000b002',
    loserId: '00000000-0000-4000-8000-00000000b003',
  });
  void store.ensureSteps(MERGE, [{ moduleId: 'crm', participationKey: 'crm', phase: 'records', trailing: false }]);
  return store;
}

async function stateOf(store: MemoryRecordMergeStore): Promise<string | undefined> {
  return (await store.load(MERGE))?.steps[0]?.state;
}

describe('MemoryRecordMergeStore.claimStep (#2012)', () => {
  it('claims a pending step once: two concurrent claims, exactly one wins', async () => {
    const store = storeWithStep();
    const results = await Promise.all([store.claimStep(STEP, ['running']), store.claimStep(STEP, ['running'])]);
    expect(results.filter((result) => result === 'claimed')).toHaveLength(1);
    expect(await stateOf(store)).toBe('running');
  });

  it('claims a failed and a deferred step', async () => {
    const store = storeWithStep();
    await store.failStep(STEP, { code: 'X' }, false);
    expect(await store.claimStep(STEP, ['running'])).toBe('claimed');
    await store.deferStep(STEP, 'module_off');
    expect(await store.claimStep(STEP, ['running'])).toBe('claimed');
  });

  it('refuses a step that is done — a job redelivered after the step completed does not re-run it', async () => {
    const store = storeWithStep();
    expect(await store.claimStep(STEP, ['running'])).toBe('claimed');
    await store.finishStep(STEP);
    expect(await store.claimStep(STEP, ['running'])).toBe('done');
    expect(await stateOf(store)).toBe('done');
  });

  it('re-opens a done step only when asked to (the finalize residue sweep)', async () => {
    const store = storeWithStep();
    await store.claimStep(STEP, ['running']);
    await store.finishStep(STEP);
    expect(await store.claimStep(STEP, ['running'], { reopenDone: true })).toBe('claimed');
    expect(await store.claimStep(STEP, ['running'], { reopenDone: true })).toBe('held');
  });

  it('refuses a running step whose claim is live, and recovers it once the claim stalled', async () => {
    const clock = { now: 1_000_000 };
    const store = storeWithStep(clock);
    expect(await store.claimStep(STEP, ['running'])).toBe('claimed');
    clock.now += RECORD_MERGE_STEP_STALL_MS - 1;
    expect(await store.claimStep(STEP, ['running'])).toBe('held');
    clock.now += 2;
    expect(await store.claimStep(STEP, ['running'])).toBe('claimed');
    // The recovering claim is live in its turn.
    expect(await store.claimStep(STEP, ['running'])).toBe('held');
  });

  it('a committed batch and a failed attempt renew the claim', async () => {
    const clock = { now: 1_000_000 };
    const store = storeWithStep(clock);
    await store.claimStep(STEP, ['running']);
    clock.now += RECORD_MERGE_STEP_STALL_MS - 1;
    await store.recordBatch(STEP, 10);
    clock.now += RECORD_MERGE_STEP_STALL_MS - 1;
    await store.failAttempt(STEP);
    clock.now += RECORD_MERGE_STEP_STALL_MS - 1;
    expect(await store.claimStep(STEP, ['running'])).toBe('held');
  });

  it('still refuses every step while the merge is not in a listed state', async () => {
    const store = storeWithStep();
    store.cancel(MERGE);
    expect(await store.claimStep(STEP, ['running'])).toBe('merge-moved-on');
    expect(await stateOf(store)).toBe('pending');
  });

  it('releases a claimed step back to pending, and only a running one (#2052)', async () => {
    const store = storeWithStep();
    await store.claimStep(STEP, ['running']);
    await store.releaseStep(STEP);
    expect(await stateOf(store)).toBe('pending');
    expect(await store.claimStep(STEP, ['running'])).toBe('claimed');
    await store.finishStep(STEP);
    await store.releaseStep(STEP);
    expect(await stateOf(store)).toBe('done');
  });
});
