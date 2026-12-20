import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, URL_REDIRECT_TEST_RUN_RETENTION_DAYS, type UrlRedirectTestRun as UrlRedirectTestRunShape } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { UrlRedirectTestRun } from '../entities/url-redirect-test-run.entity.js';
import { refusalError } from '../services/issues.js';
import { runLimitRefusal } from '../workers/test-run.worker.js';

/**
 * The live tester's Commands (`specs/213-url-redirects/` T105; `contracts/admin-api.md` §4;
 * Constitution XIII): `url_redirect.test_run.create` and `url_redirect.test_run.cancel`. A
 * simulate is a read and runs neither (research R-9).
 *
 * **Create** takes `url_redirects:test_runs` for its transaction, so two starts cannot both pass
 * the limits (ruling OQ-5): one queued or running run per administrator, two on the instance, at
 * most 10 000 addresses. A run that has been queued or running for longer than
 * {@link TEST_RUN_STALE_AFTER_MS} no longer counts: its worker is gone, and it would otherwise hold
 * the limit until it expires. The audit entry holds the run's id, channel, base kind and count —
 * never the addresses, and never the base URL's credentials, which a base URL cannot carry.
 *
 * **Cancel** moves a queued or running run to `cancelled`; the worker sees it before its next row.
 * A run already finished answers as it is, with no audit entry.
 */

const TEST_RUNS_LOCK_KEY = 'url_redirects:test_runs';
/** A queued or running run this old no longer holds a limit. */
export const TEST_RUN_STALE_AFTER_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CreateTestRunInput {
  readonly runId: string;
  readonly salesChannelId: string;
  readonly baseUrl: string;
  readonly baseKind: 'own_origin' | 'allow_listed';
  readonly total: number;
  readonly adminUserId: string;
  /** Default: now. */
  readonly now?: Date;
}

/**
 * The run as stored, with its author by id only. The routes answer it with the name beside, which
 * `TesterService` attaches after the read or after the Command commits (213 T160): a Command's result
 * and its audit state never carry a name.
 */
export type TestRunRecordShape = Omit<UrlRedirectTestRunShape, 'createdByName'>;

export function testRunShape(run: UrlRedirectTestRun): TestRunRecordShape {
  return {
    id: run.id,
    salesChannelId: run.salesChannelId,
    baseUrl: run.baseUrl,
    baseKind: run.baseKind,
    status: run.status,
    total: run.total,
    passed: run.passed,
    failed: run.failed,
    errored: run.errored,
    createdByAdminUserId: run.createdByAdminUserId,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt == null ? null : run.finishedAt.toISOString(),
    expiresAt: run.expiresAt.toISOString(),
  };
}

async function activeCounts(em: EntityManager, adminUserId: string, now: Date): Promise<{ byAdministrator: number; onInstance: number }> {
  const rows = await em.execute<Array<{ mine: number; all: number }>>(
    `select count(*) filter (where created_by_admin_user_id = ?)::int as mine, count(*)::int as all
       from url_redirect_test_runs
      where status in ('queued', 'running') and created_at > ?`,
    [adminUserId, new Date(now.getTime() - TEST_RUN_STALE_AFTER_MS)],
  );
  return { byAdministrator: rows[0]?.mine ?? 0, onInstance: rows[0]?.all ?? 0 };
}

export function makeCreateTestRunCommand(input: CreateTestRunInput): Command<TestRunRecordShape> {
  return {
    action: 'url_redirect.test_run.create',
    objectType: 'url_redirect_test_run',
    objectId: input.runId,
    run: async ({ em }) => {
      await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [TEST_RUNS_LOCK_KEY]);
      const now = input.now ?? new Date();
      const refusal = runLimitRefusal({ addresses: input.total, ...(await activeCounts(em as EntityManager, input.adminUserId, now)) });
      if (refusal !== null) throw refusalError({ code: 'URL_REDIRECT_TEST_LIMIT_REACHED', details: refusal });
      const run = em.create(UrlRedirectTestRun, {
        id: input.runId,
        salesChannelId: input.salesChannelId,
        baseUrl: input.baseUrl,
        baseKind: input.baseKind,
        status: 'queued',
        total: input.total,
        createdByAdminUserId: input.adminUserId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + URL_REDIRECT_TEST_RUN_RETENTION_DAYS * DAY_MS),
      });
      await em.flush();
      return {
        result: testRunShape(run),
        before: null,
        after: { salesChannelId: input.salesChannelId, baseKind: input.baseKind, total: input.total, status: 'queued' },
      };
    },
  };
}

export function makeCancelTestRunCommand(input: { readonly runId: string }): Command<TestRunRecordShape> {
  return {
    action: 'url_redirect.test_run.cancel',
    objectType: 'url_redirect_test_run',
    objectId: input.runId,
    run: async ({ em }) => {
      const run = await em.findOne(UrlRedirectTestRun, { id: input.runId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (run === null) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This test run does not exist.', { runId: input.runId });
      if (run.status !== 'queued' && run.status !== 'running') return { result: testRunShape(run), skipAudit: true };
      const before = run.status;
      run.status = 'cancelled';
      run.finishedAt = new Date();
      await em.flush();
      return { result: testRunShape(run), before: { status: before }, after: { status: 'cancelled' } };
    },
  };
}
