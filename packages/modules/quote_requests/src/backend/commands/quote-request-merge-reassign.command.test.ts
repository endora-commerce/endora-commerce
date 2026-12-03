import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { MergeStepInput } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { makeQuoteRequestMergeReassignCommand } from './quote-request-merge-reassign.command.js';

/**
 * Issue #2111 — the `records` part of `quote_request.merge_reassign` re-points
 * a quote request, and `QuoteRequest.version` is bumped on every row mutation
 * (the `If-Match` contract), so the re-point bumps it. The notification rows
 * and the negotiation policy carry no `version` column. The database-backed
 * proof — a PATCH with the pre-merge `If-Match` refused — is
 * `backend/test/integration/quote_requests/organization-merge-participant.test.ts`.
 */

const INPUT: MergeStepInput = {
  mergeId: '00000000-0000-4000-8000-00000000e001',
  hostType: 'organization',
  survivorId: '00000000-0000-4000-8000-00000000a001',
  loserId: '00000000-0000-4000-8000-00000000a002',
  hostContext: {},
  batchSize: 10,
};

/** A fake `em` that records each statement and answers the quote-request update with one moved row. */
function recordingEm() {
  const statements: string[] = [];
  const em = {
    execute: async (sql: string) => {
      statements.push(sql);
      return sql.startsWith('update "quote_requests"') ? [{ id: 'q1' }] : [];
    },
  } as unknown as EntityManager;
  return { em, statements };
}

const updateOf = (statements: readonly string[], table: string): string => {
  const found = statements.find((sql) => sql.startsWith(`update "${table}"`));
  expect(found, `an update of ${table}`).toBeDefined();
  return found!;
};

describe('quote_request.merge_reassign — version (#2111)', () => {
  it('bumps a re-pointed quote request’s version, and only where the table carries one', async () => {
    const { em, statements } = recordingEm();
    const outcome = await makeQuoteRequestMergeReassignCommand('records', INPUT).run({ em } as unknown as CommandContext);

    expect(updateOf(statements, 'quote_requests')).toMatch(/"version" = "version" \+ 1/);
    expect(updateOf(statements, 'quote_request_notifications')).not.toMatch(/"version"/);
    expect(outcome).toMatchObject({ result: { moved: 1, ids: ['q1'] } });
  });

  it('leaves the negotiation policy, which has no version column, as it was', async () => {
    const { em, statements } = recordingEm();
    await makeQuoteRequestMergeReassignCommand('policy', INPUT).run({ em } as unknown as CommandContext);
    expect(updateOf(statements, 'quote_request_org_policies')).not.toMatch(/"version"/);
  });
});
