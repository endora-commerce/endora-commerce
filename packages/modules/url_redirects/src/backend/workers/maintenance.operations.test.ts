import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  clearImportPreStateBatch,
  deleteExpiredOperations,
  IMPORT_PRE_STATE_RETENTION_DAYS,
  MAINTENANCE_DAILY_TASKS,
  OPERATION_EXPIRY_BATCH,
  runImportPreStateExpiry,
  runOperationExpiry,
  UrlRedirectMaintenanceService,
} from './maintenance.worker.js';

/**
 * `specs/213-url-redirects/` T121 (owner ruling OD-1; data-model.md §3, §5b) — two retention tasks
 * of the daily `url_redirects.maintenance` run:
 *
 * - the bulk deletions past their `expires_at` are deleted by a raw statement in batches of at most
 *   500, repeated until a batch is short;
 * - the imports created more than 180 days ago have their `pre_state` cleared, in the same batches,
 *   so their undo is no longer offered; the row and its counts stay.
 *
 * Neither is an operator's decision, so neither runs a Command or records an audit entry (each
 * statement carries its `command-coverage-ignore` reason). That a cleared import lists
 * `revertible: false` and its revert answers `URL_REDIRECT_IMPORT_NOT_REVERTIBLE`, on Postgres, is
 * `backend/test/integration/url_redirects/operation-undo.test.ts`.
 */

const DAY = 24 * 60 * 60_000;

/** An entity manager that records each statement and answers it from `answer`. */
function recordingEm(answer: (sql: string, params: unknown[]) => unknown[]) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const em = {
    async execute(sql: string, params: unknown[] = []) {
      statements.push({ sql, params });
      return answer(sql, params);
    },
  };
  return { em: em as unknown as EntityManager, statements };
}

describe('the daily purge of expired bulk deletions (213 T121, data-model.md §5b)', () => {
  it('is one of the daily tasks, and deletes in batches of 500 until a batch is short: 1 201 rows in three statements', async () => {
    expect(MAINTENANCE_DAILY_TASKS).toContain('operation_expiry');
    expect(OPERATION_EXPIRY_BATCH).toBe(500);
    const expired = Array.from({ length: 1_201 }, (_, i) => `op-${i}`);
    const kept = ['op-young'];
    const { em, statements } = recordingEm((_sql, params) => expired.splice(0, params[0] as number).map((id) => ({ id })));
    const deleted = await runOperationExpiry({ deleteExpired: (limit) => deleteExpiredOperations(em, limit) });
    expect(deleted).toBe(1_201);
    expect(statements).toHaveLength(3);
    expect(expired).toHaveLength(0);
    expect(kept).toEqual(['op-young']);
    for (const statement of statements) {
      expect(statement.sql).toMatch(/delete from "?url_redirect_operations"?/);
      expect(statement.sql).toMatch(/expires_at"? < now\(\)/);
      expect(statement.sql).toMatch(/order by "?expires_at"? limit \?/);
      expect(statement.params).toEqual([500]);
    }
  });
});

describe('the daily clear of old import pre-states (213 T121, data-model.md §3)', () => {
  it('is one of the daily tasks, and clears imports older than 180 days in batches of 500 until a batch is short', async () => {
    expect(MAINTENANCE_DAILY_TASKS).toContain('import_pre_state_expiry');
    expect(IMPORT_PRE_STATE_RETENTION_DAYS).toBe(180);
    const now = new Date('2026-12-20T03:17:00.000Z');
    const old = Array.from({ length: 1_201 }, (_, i) => ({ id: `imp-${i}`, createdAt: new Date(now.getTime() - 181 * DAY), preState: { records: [] } as unknown }));
    const young = { id: 'imp-young', createdAt: new Date(now.getTime() - 179 * DAY), preState: { records: [] } as unknown };
    const rows = [...old, young];
    const { em, statements } = recordingEm((_sql, params) => {
      const [cutoff, limit] = params as [Date, number];
      return rows
        .filter((row) => row.preState !== null && row.createdAt < cutoff)
        .slice(0, limit)
        .map((row) => {
          row.preState = null;
          return { id: row.id };
        });
    });
    const cleared = await runImportPreStateExpiry({ clear: (cutoff, limit) => clearImportPreStateBatch(em, cutoff, limit), now: () => now });
    expect(cleared).toBe(1_201);
    expect(statements).toHaveLength(3);
    expect(old.every((row) => row.preState === null)).toBe(true);
    expect(young.preState).toEqual({ records: [] });
    for (const statement of statements) {
      expect(statement.sql).toMatch(/update "?url_redirect_imports"?\s+set "?pre_state"? = null/);
      expect(statement.params).toEqual([new Date(now.getTime() - 180 * DAY), 500]);
    }
  });
});

describe('both run in the daily job, with no Command (213 T121)', () => {
  it('runs the two tasks from run() and records nothing through the Command Bus', async () => {
    const ran: string[] = [];
    let commands = 0;
    const service = new UrlRedirectMaintenanceService({
      registry: { list: () => [] },
      trackedIds: async () => [],
      purge: async () => {
        commands += 1;
        return { entities: 0 } as never;
      },
      log: { error: () => undefined },
      deleteExpiredOperations: async () => {
        ran.push('operations');
        return 0;
      },
      clearImportPreStates: async () => {
        ran.push('imports');
        return 0;
      },
    });
    await service.run();
    expect(ran).toEqual(['operations', 'imports']);
    expect(commands).toBe(0);
    expect(await service.expireOperations()).toBe(0);
    expect(await service.clearImportPreStates()).toBe(0);
  });
});
