import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import {
  makeFillQuoteRequestPartiesCommand,
  type FillPartiesDeps,
  type FillPartiesSkip,
} from '../commands/party-commands.js';

/** One quote with an empty payer, and the payer the fill gives it (`null` = stays empty). */
export interface PartiesFillRow {
  readonly quoteRequestId: string;
  readonly businessId: string;
  readonly organizationId: string;
  readonly payerOrganizationId: string | null;
  /** Why the payer stays empty; `null` when the fill gives it one. */
  readonly skipped: FillPartiesSkip | null;
}

/** One quote the pass could not fill: its error code (`HttpError.code`, else the error's name). */
export interface PartiesFillFailure {
  readonly quoteRequestId: string;
  readonly businessId: string;
  readonly code: string;
  readonly message: string;
}

export interface PartiesFillReport {
  readonly applied: boolean;
  /** Every quote whose payer was empty when the pass read it and that did not fail, oldest first. */
  readonly rows: readonly PartiesFillRow[];
  /** Quotes whose fill threw; the others were still filled, and the next run picks these up. */
  readonly failed: readonly PartiesFillFailure[];
  /** Quotes the pass wrote a payer to (`0` on a dry run). */
  readonly filled: number;
}

export interface PartiesFillServiceDeps extends FillPartiesDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly systemScope: <T>(reason: string, fn: () => Promise<T>) => Promise<T>;
}

const SCOPE_REASON = 'quote_requests parties-fill (spec 199 FR-013)';

/**
 * `specs/199-quote-request-parties/` T041 (FR-013, research R-14) — the operator's one-time fill of
 * the payer of quotes that exist at the upgrade, behind `pnpm run cli quote_requests parties-fill`.
 *
 * A dry run reads only: each quote with an empty payer and the payer it would get (the branch's
 * preset today; none with several payer links). `apply` writes each through
 * `quote_request.fill_parties`, one Command per quote, so one quote's failure leaves the others
 * filled and the next run picks it up again; the pass catches each quote's failure, lists it with
 * its error code and goes on. A second run finds only the quotes left empty.
 */
export class PartiesFillService {
  constructor(private readonly deps: PartiesFillServiceDeps) {}

  run(options: { apply: boolean }): Promise<PartiesFillReport> {
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const em = this.deps.emFactory().fork();
      const quotes = await em.find(
        QuoteRequest,
        { payerOrganizationId: null },
        { orderBy: { createdAt: 'asc', id: 'asc' }, fields: ['id', 'businessId', 'organizationId', 'salesChannelId', 'status'] },
      );
      const rows: PartiesFillRow[] = [];
      const failed: PartiesFillFailure[] = [];
      let filled = 0;
      for (const quote of quotes) {
        try {
          if (options.apply) {
            const result = await this.deps.commandBus.run(makeFillQuoteRequestPartiesCommand(this.deps, { quoteRequestId: quote.id }));
            if (result.payerOrganizationId !== null) filled += 1;
            rows.push(row(quote, result.payerOrganizationId, result.skipped));
          } else if (quote.status === 'Superseded') {
            rows.push(row(quote, null, 'superseded'));
          } else {
            const resolved = await this.deps.partyCandidates.resolve(quote.organizationId, quote.salesChannelId ?? null);
            const preset = resolved?.preset ?? null;
            rows.push(row(quote, preset, resolved === null ? 'branch_not_found' : preset === null ? 'several_payer_links' : null));
          }
        } catch (error) {
          // A disabled module is not one quote's failure: stop the pass instead of listing it.
          rethrowIfModuleDisabled(error);
          failed.push({
            quoteRequestId: quote.id,
            businessId: quote.businessId,
            code: error instanceof HttpError ? String(error.code) : error instanceof Error ? error.name : 'unknown',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { applied: options.apply, rows, failed, filled };
    });
  }
}

function row(
  quote: Pick<QuoteRequest, 'id' | 'businessId' | 'organizationId'>,
  payer: string | null,
  skipped: FillPartiesSkip | null,
): PartiesFillRow {
  return { quoteRequestId: quote.id, businessId: quote.businessId, organizationId: quote.organizationId, payerOrganizationId: payer, skipped };
}
