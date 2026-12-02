import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type { PartiesFillReport } from '../services/parties-fill-service.js';
import type { QuoteRequestsCradle } from '../index.js';

const TAG = '[quote_requests parties-fill]';

/**
 * `pnpm run cli quote_requests parties-fill [--apply]` — `specs/194-quote-request-parties/` T041
 * (FR-013, research R-14). Without `--apply` a dry run: it lists the quotes whose payer is empty
 * and the payer each would get, and writes nothing. With `--apply` it fills them through
 * `quote_request.fill_parties` (system actor, a `parties-filled` history entry, no notification).
 * Idempotent: a second run changes nothing already filled.
 */
export function describePartiesFill(report: PartiesFillReport): string[] {
  const lines = report.rows.map(
    (row) =>
      `${TAG} quote ${row.businessId} (${row.quoteRequestId}) branch=${row.organizationId} ` +
      (row.payerOrganizationId === null ? 'payer stays empty (several payer links: the operator picks)' : `payer=${row.payerOrganizationId}`),
  );
  const empty = report.rows.filter((row) => row.payerOrganizationId === null).length;
  lines.push(`${TAG} examined=${report.rows.length} ${report.applied ? `filled=${report.filled}` : `would_fill=${report.rows.length - empty}`} stays_empty=${empty}`);
  if (!report.applied && report.rows.length > empty) lines.push(`${TAG} dry run: nothing was written. Run again with --apply to fill the above.`);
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
  return 0;
}
