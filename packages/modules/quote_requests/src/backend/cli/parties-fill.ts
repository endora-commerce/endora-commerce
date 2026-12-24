import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type { FillPartiesSkip } from '../commands/party-commands.js';
import type { PartiesFillReport } from '../services/parties-fill-service.js';
import type { QuoteRequestsCradle } from '../index.js';

const TAG = '[quote_requests parties-fill]';

/**
 * `pnpm run cli quote_requests parties-fill [--apply]` — `specs/199-quote-request-parties/` T041
 * (FR-013, research R-14). Without `--apply` a dry run: it lists the quotes whose payer is empty
 * and the payer each would get, and writes nothing. With `--apply` it fills them through
 * `quote_request.fill_parties` (system actor, a `parties-filled` history entry, no notification).
 * Idempotent: a second run changes nothing already filled. A quote that fails is listed with its
 * error code and the run goes on; the exit code is then 1.
 */
const SKIP_REASON: Record<FillPartiesSkip, string> = {
  several_payer_links: 'several payer links: the operator picks',
  branch_not_found: 'the branch no longer exists',
  payer_set: 'a payer was set meanwhile',
  superseded: 'replaced by a newer quote',
};

export function describePartiesFill(report: PartiesFillReport): string[] {
  const lines = report.rows.map(
    (row) =>
      `${TAG} quote ${row.businessId} (${row.quoteRequestId}) branch=${row.organizationId} ` +
      (row.payerOrganizationId === null
        ? `payer stays empty (${row.skipped === null ? 'no preset' : SKIP_REASON[row.skipped]})`
        : `payer=${row.payerOrganizationId}`),
  );
  for (const failure of report.failed) {
    lines.push(`${TAG} quote ${failure.businessId} (${failure.quoteRequestId}) failed: ${failure.code} ${failure.message}`);
  }
  const empty = report.rows.filter((row) => row.payerOrganizationId === null).length;
  const examined = report.rows.length + report.failed.length;
  lines.push(
    `${TAG} examined=${examined} ${report.applied ? `filled=${report.filled}` : `would_fill=${report.rows.length - empty}`} ` +
      `stays_empty=${empty} failed=${report.failed.length}`,
  );
  if (!report.applied && report.rows.length > empty) lines.push(`${TAG} dry run: nothing was written. Run again with --apply to fill the above.`);
  if (report.failed.length > 0) lines.push(`${TAG} the failed quotes were left as they were; run again to retry them.`);
  return lines;
}

export async function partiesFill({ ctx, argv, out, err }: ModuleCliCommandContext<ModuleContext>): Promise<number> {
  let apply = false;
  for (const arg of argv) {
    if (arg === '--') continue;
    if (arg === '--apply') {
      apply = true;
      continue;
    }
    err(`${TAG} unknown argument: ${arg}. Usage: parties-fill [--apply]`);
    return 2;
  }
  const report = await ctx.cradle<QuoteRequestsCradle>().quoteRequests.handle().partiesFill.run({ apply });
  for (const line of describePartiesFill(report)) out(line);
  return report.failed.length > 0 ? 1 : 0;
}
