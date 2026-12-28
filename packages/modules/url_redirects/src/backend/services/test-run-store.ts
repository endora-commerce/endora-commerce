import type { EntityManager } from '@mikro-orm/postgresql';
import { URL_REDIRECT_TEST_NOT_AN_ADDRESS, type UrlRedirectTestResult, type UrlRedirectTestRun } from '@endora-commerce/contracts';
import type { StoredTestOutcome } from '../entities/url-redirect-test-result.entity.js';
import type { TestRunRecord, TestRunStore } from '../workers/test-run.worker.js';

/**
 * The live tester run's progress, as its worker writes it (`specs/213-url-redirects/` T105,
 * data-model.md §5): the move to `running`, the rows and their counts, the finish.
 *
 * These are a run's results, not an operator's decision: the run was started by
 * `url_redirect.test_run.create`, and its cancel is `url_redirect.test_run.cancel`. Each statement
 * leaves a cancelled run cancelled.
 */

/** The outcomes counted as `failed`; `pass` is `passed`, `error` and `not_an_address` are `errored`; a restricted row and one with nothing to compare are neither. */
const FAILED_OUTCOMES = new Set(['fail', 'loop', 'too_many_hops', 'left_allowed_hosts']);

/**
 * A row's outcome as its column stores it, and back. A row with no expected address is stored as
 * `pass`; whether it was redirected is its number of hops, and gone its final status, which the
 * read answers (issue #3131). A line that is no address is stored as an `error` with its code.
 */
export function storedOutcome(outcome: UrlRedirectTestResult['outcome']): StoredTestOutcome {
  if (outcome === 'redirected' || outcome === 'gone' || outcome === 'not_redirected') return 'pass';
  return outcome === 'not_an_address' ? 'error' : outcome;
}

export function readOutcome(row: {
  readonly outcome: StoredTestOutcome;
  readonly expectedUrl: string | null;
  readonly hops: number;
  readonly finalStatus: number | null;
  readonly errorCode: string | null;
}): UrlRedirectTestResult['outcome'] {
  if (row.outcome === 'error' && row.errorCode === URL_REDIRECT_TEST_NOT_AN_ADDRESS) return 'not_an_address';
  if (row.outcome !== 'pass' || row.expectedUrl !== null) return row.outcome;
  if (row.finalStatus === 410) return 'gone';
  return row.hops > 0 ? 'redirected' : 'not_redirected';
}

/** The longest address a row column holds; a longer remote `Location` is kept cut. */
const URL_COLUMN_MAX = 2048;

const clip = (value: string | null): string | null => (value === null ? null : value.slice(0, URL_COLUMN_MAX));

export function createTestRunStore(emFactory: () => EntityManager): TestRunStore {
  return {
    async begin(runId) {
      // command-coverage-ignore: a live tester run's own progress, started by
      // `url_redirect.test_run.create`; it records no operator decision.
      const rows = await emFactory().execute<Array<{ id: string; sales_channel_id: string; base_url: string; base_kind: TestRunRecord['baseKind']; status: TestRunRecord['status'] }>>(
        `update url_redirect_test_runs set status = 'running'
          where id = ? and status = 'queued'
          returning id, sales_channel_id, base_url, base_kind, status`,
        [runId],
      );
      const row = rows[0];
      if (row === undefined) return null;
      return { id: row.id, salesChannelId: row.sales_channel_id, baseUrl: row.base_url, baseKind: row.base_kind, status: row.status };
    },

    async status(runId) {
      const rows = await emFactory().execute<Array<{ status: UrlRedirectTestRun['status'] }>>(`select status from url_redirect_test_runs where id = ?`, [runId]);
      return rows[0]?.status ?? null;
    },

    async record(runId, results) {
      if (results.length === 0) return;
      const em = emFactory();
      const values: unknown[] = [];
      const tuples = results.map((row: UrlRedirectTestResult) => {
        values.push(runId, row.rowNumber, clip(row.inputUrl), clip(row.expectedUrl), row.firstStatus, row.hops, clip(row.finalUrl), row.finalStatus, storedOutcome(row.outcome), row.errorCode, JSON.stringify(row.chain));
        return '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)';
      });
      const passed = results.filter((row) => row.outcome === 'pass').length;
      const failed = results.filter((row) => FAILED_OUTCOMES.has(row.outcome)).length;
      const errored = results.filter((row) => storedOutcome(row.outcome) === 'error').length;
      await em.transactional(async (tx) => {
        // command-coverage-ignore: a live tester run's rows, written by its worker; the run was
        // started by `url_redirect.test_run.create`, which has its audit entry.
        await tx.execute(
          `insert into url_redirect_test_results
             (run_id, row_number, input_url, expected_url, first_status, hops, final_url, final_status, outcome, error_code, chain)
           values ${tuples.join(', ')}
           on conflict (run_id, row_number) do nothing`,
          values,
        );
        // command-coverage-ignore: the run's counts, kept with its rows.
        await tx.execute(
          `update url_redirect_test_runs set passed = passed + ?, failed = failed + ?, errored = errored + ? where id = ?`,
          [passed, failed, errored, runId],
        );
      });
    },

    async finish(runId, status) {
      // command-coverage-ignore: a live tester run's end, written by its worker; a cancelled run stays cancelled.
      await emFactory().execute(`update url_redirect_test_runs set status = ?, finished_at = now() where id = ? and status = 'running'`, [status, runId]);
    },
  };
}
