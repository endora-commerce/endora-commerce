import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { MergeHostImplementation, MergeParticipant, MergeStepInput, ModuleManifest } from '@endora-commerce/contracts';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { mergeDeclarationsFrom } from '../../../../packages/platform/src/kernel/merge/declarations.js';
import { RecordMergeRegistry } from '../../../../packages/platform/src/kernel/merge/registry.js';
import { runRecordMerge, type RecordMergeRunnerDeps } from '../../../../packages/platform/src/kernel/merge/runner.js';
import {
  PostgresRecordMergeStore,
  RECORD_MERGE_STEP_STALL_MS,
} from '../../../../packages/platform/src/kernel/merge/store.js';

/**
 * Issue #2015 — two runners on one merge, and a runner that dies, over a real
 * Postgres (`specs/192-organization-merge/` R-2, R-3, R-10, R-11).
 *
 * `runner.test.ts` holds the runner over the memory store and
 * `record-merge-claim-step.test.ts` the claim alone over Postgres. Here the real
 * runner, the real store and a participant that moves real rows meet: a batch
 * and the count of it are two commits, and only a database shows what a runner
 * that stops between them leaves behind.
 *
 * A step that keeps failing, the freeze and the resume are held where the admin
 * routes and the write guard are composed (`organization-merge.test.ts`).
 */

const ROWS = 'x2015_merge_rows';
const BATCH = 2;

describe('runRecordMerge over Postgres (#2015)', () => {
  let db: TestDb;
  const merges: string[] = [];

  const sql = <T>(statement: string, params: unknown[] = []): Promise<T> =>
    db.orm.em.fork().getConnection().execute(statement, params) as Promise<T>;

  beforeAll(async () => {
    db = await setupTestDb();
    await sql(
      `create table "${ROWS}" ("id" uuid primary key default gen_random_uuid(), "organization_id" uuid not null, "moves" int not null default 0)`,
    );
  }, 60_000);

  afterEach(async () => {
    await sql(`delete from "${ROWS}"`);
    for (const id of merges.splice(0)) await sql(`delete from "record_merges" where "id" = ?`, [id]);
  });

  afterAll(async () => {
    await sql(`drop table if exists "${ROWS}"`);
    await db.close();
  });

  interface Merge {
    readonly id: string;
    readonly survivorId: string;
    readonly loserId: string;
  }

  /** A running merge whose loser holds `rows` rows, each to be moved exactly once. */
  async function seed(rows: number): Promise<Merge> {
    const merge = { id: randomUUID(), survivorId: randomUUID(), loserId: randomUUID() };
    merges.push(merge.id);
    await sql(
      `insert into "record_merges" ("id", "host_type", "survivor_id", "loser_id", "actor_kind") values (?, 'organization', ?, ?, 'system')`,
      [merge.id, merge.survivorId, merge.loserId],
    );
    await sql(`insert into "${ROWS}" ("organization_id") select ?::uuid from generate_series(1, ?::int)`, [merge.loserId, rows]);
    return merge;
  }

  /** One runner of its own process: its own store and registry, over the one database. */
  function runner(options: { store?: PostgresRecordMergeStore; inBatch?: () => Promise<void> } = {}): {
    deps: RecordMergeRunnerDeps;
    batches: number[];
    finalized: string[];
  } {
    const batches: number[] = [];
    const finalized: string[] = [];
    const participant: MergeParticipant<'organization'> = {
      host: 'organization',
      preview: async ({ loserId }) => {
        const [row] = await sql<{ n: number }[]>(`select count(*)::int as n from "${ROWS}" where "organization_id" = ?`, [loserId]);
        return { counts: { 'X.organizationId': row!.n }, conflicts: [], warnings: [], refusals: [] };
      },
      applyBatch: async (input: MergeStepInput) => {
        const rows = await sql<unknown[]>(
          `update "${ROWS}" set "organization_id" = ?, "moves" = "moves" + 1 where "id" in ` +
            `(select "id" from "${ROWS}" where "organization_id" = ? order by "id" limit ?) returning "id"`,
          [input.survivorId, input.loserId, input.batchSize],
        );
        batches.push(rows.length);
        await options.inBatch?.();
        return { moved: rows.length };
      },
    };
    const host: MergeHostImplementation<'organization'> = {
      host: 'organization',
      preview: async () => ({ refusals: [], fields: [], customFields: [], counts: {}, warnings: [] }),
      applyStructureBatch: async () => ({ moved: 0 }),
      finalize: async ({ mergeId }) => void finalized.push(mergeId),
    };
    const registry = new RecordMergeRegistry();
    registry.registerHost('organizations', host);
    registry.registerParticipant('orders', 'organization', 'orders', participant);
    registry.seal({
      declarations: mergeDeclarationsFrom([
        { id: 'organizations', merge: { hosts: [{ type: 'organization' }] } },
        {
          id: 'orders',
          merge: {
            participates: [
              {
                host: 'organization',
                key: 'orders',
                phase: 'records',
                references: [{ entity: 'X', property: 'organizationId', disposition: 're_point' }],
              },
            ],
          },
        },
      ] as unknown as ModuleManifest[]),
    });
    return {
      batches,
      finalized,
      deps: {
        store: options.store ?? new PostgresRecordMergeStore(() => db.orm.em),
        registry,
        isPresent: () => true,
        enterScope: (_reason, run) => run(),
        sleep: async () => {},
        defaultBatchSize: BATCH,
        onChanged: async () => {},
        log: { info: () => {}, warn: () => {}, error: () => {} },
      },
    };
  }

  const rowsOf = async (organizationId: string): Promise<number[]> =>
    (await sql<{ moves: number }[]>(`select "moves" from "${ROWS}" where "organization_id" = ?`, [organizationId])).map((row) => row.moves);

  const ordersStep = async (merge: Merge) =>
    (await new PostgresRecordMergeStore(() => db.orm.em).load(merge.id))!.steps.find((step) => step.moduleId === 'orders')!;

  const stateOf = async (merge: Merge): Promise<string> =>
    (await new PostgresRecordMergeStore(() => db.orm.em).load(merge.id))!.merge.state;

  /** Age every live claim past the stall, instead of waiting ten minutes for it. */
  const stall = (merge: Merge): Promise<unknown> =>
    sql(
      `update "record_merge_steps" set "started_at" = now() - (? * interval '1 millisecond') where "merge_id" = ? and "state" = 'running'`,
      [RECORD_MERGE_STEP_STALL_MS + 1_000, merge.id],
    );

  it('a second runner arriving while the first is inside a step moves nothing, and the merge completes once', async () => {
    const merge = await seed(5);
    let entered!: () => void;
    let release!: () => void;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = runner({
      inBatch: async () => {
        entered();
        await gate;
      },
    });
    const second = runner();

    const running = runRecordMerge(merge.id, first.deps);
    await inside;
    await expect(runRecordMerge(merge.id, second.deps)).resolves.toBe('stopped');
    expect(second.batches).toEqual([]);
    release();
    await expect(running).resolves.toBe('completed');

    expect(first.batches).toEqual([2, 2, 1, 0]);
    expect([...first.finalized, ...second.finalized]).toEqual([merge.id]);
    expect(await rowsOf(merge.survivorId)).toEqual([1, 1, 1, 1, 1]);
    expect(await ordersStep(merge)).toMatchObject({ state: 'done', movedCount: 5, batchCount: 3 });
  });

  it('runners started together run the step in one of them, and move every row once', async () => {
    const merge = await seed(7);
    const runners = Array.from({ length: 4 }, () => runner());
    const outcomes = await Promise.all(runners.map((each) => runRecordMerge(merge.id, each.deps)));
    // The one that lost every claim leaves; the sweep enqueues a merge still running.
    if (!outcomes.includes('completed')) await runRecordMerge(merge.id, runners[0]!.deps);

    expect(runners.filter((each) => each.batches.length > 0)).toHaveLength(1);
    expect(await stateOf(merge)).toBe('completed');
    expect(await rowsOf(merge.loserId)).toEqual([]);
    expect(await rowsOf(merge.survivorId)).toEqual(Array.from({ length: 7 }, () => 1));
    expect(await ordersStep(merge)).toMatchObject({ state: 'done', movedCount: 7 });
  });

  /** A store whose runner's process ends at its first `recordBatch`: the call never answers. */
  class DyingStore extends PostgresRecordMergeStore {
    readonly died: Promise<void>;
    #die!: () => void;

    constructor(private readonly counts: boolean) {
      super(() => db.orm.em);
      this.died = new Promise<void>((resolve) => (this.#die = resolve));
    }

    override async recordBatch(...args: Parameters<PostgresRecordMergeStore['recordBatch']>): Promise<never> {
      if (this.counts) await super.recordBatch(...args);
      this.#die();
      return new Promise<never>(() => {});
    }
  }

  it.each([
    // The batch and its count are two commits; the count is a progress figure
    // and may miss the last batch, never count one twice.
    ['between two batches', true, 5],
    ['after a batch committed and before it was counted', false, 3],
  ] as const)('a runner that dies %s: the step waits for the stall, then moves only what is left', async (_when, counts, counted) => {
    const merge = await seed(5);
    const store = new DyingStore(counts);
    const dead = runner({ store });
    void runRecordMerge(merge.id, dead.deps);
    await store.died;
    expect(dead.batches).toEqual([2]);
    expect(await rowsOf(merge.loserId)).toHaveLength(3);

    // Its claim is still live: nobody can tell it is dead.
    const early = runner();
    await expect(runRecordMerge(merge.id, early.deps)).resolves.toBe('stopped');
    expect(early.batches).toEqual([]);
    expect(await stateOf(merge)).toBe('running');
    // The sweep offers a running merge again, which is what brings the next runner.
    expect((await store.catchUpCandidates()).map((candidate) => candidate.mergeId)).toContain(merge.id);

    await stall(merge);
    const next = runner();
    await expect(runRecordMerge(merge.id, next.deps)).resolves.toBe('completed');
    expect(next.batches).toEqual([2, 1, 0]);
    expect([...dead.finalized, ...next.finalized]).toEqual([merge.id]);
    expect(await rowsOf(merge.loserId)).toEqual([]);
    expect(await rowsOf(merge.survivorId)).toEqual([1, 1, 1, 1, 1]);
    expect(await ordersStep(merge)).toMatchObject({ state: 'done', movedCount: counted });
  });
});
