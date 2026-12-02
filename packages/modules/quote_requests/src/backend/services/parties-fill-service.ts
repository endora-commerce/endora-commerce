import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { makeFillQuoteRequestPartiesCommand, type FillPartiesDeps } from '../commands/party-commands.js';

/** One quote with an empty payer, and the payer the fill gives it (`null` = stays empty). */
export interface PartiesFillRow {
  readonly quoteRequestId: string;
  readonly businessId: string;
  readonly organizationId: string;
  readonly payerOrganizationId: string | null;
}

export interface PartiesFillReport {
  readonly applied: boolean;
  /** Every quote whose payer was empty when the pass read it, oldest first. */
  readonly rows: readonly PartiesFillRow[];
  /** Quotes the pass wrote a payer to (`0` on a dry run). */
  readonly filled: number;
}

export interface PartiesFillServiceDeps extends FillPartiesDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly systemScope: <T>(reason: string, fn: () => Promise<T>) => Promise<T>;
}

const SCOPE_REASON = 'quote_requests parties-fill (spec 194 FR-013)';

/**
 * `specs/194-quote-request-parties/` T041 (FR-013, research R-14) — the operator's one-time fill of
 * the payer of quotes that exist at the upgrade, behind `pnpm run cli quote_requests parties-fill`.
 *
 * A dry run reads only: each quote with an empty payer and the payer it would get (the branch's
 * preset today; none with several payer links). `apply` writes each through
 * `quote_request.fill_parties`, one Command per quote, so one quote's failure leaves the others
 * filled and the next run picks it up again. A second run finds only the quotes left empty.
 */
export class PartiesFillService {
  constructor(private readonly deps: PartiesFillServiceDeps) {}

  run(options: { apply: boolean }): Promise<PartiesFillReport> {
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const em = this.deps.emFactory().fork();
      const quotes = await em.find(
        QuoteRequest,
        { payerOrganizationId: null },
        { orderBy: { createdAt: 'asc', id: 'asc' }, fields: ['id', 'businessId', 'organizationId', 'salesChannelId'] },
      );
      const rows: PartiesFillRow[] = [];
      let filled = 0;
      for (const quote of quotes) {
        if (options.apply) {
          const result = await this.deps.commandBus.run(makeFillQuoteRequestPartiesCommand(this.deps, { quoteRequestId: quote.id }));
          if (result.payerOrganizationId !== null) filled += 1;
          rows.push(row(quote, result.payerOrganizationId));
        } else {
          const preset = (await this.deps.partyCandidates.resolve(quote.organizationId, quote.salesChannelId ?? null))?.preset ?? null;
          rows.push(row(quote, preset));
        }
      }
      return { applied: options.apply, rows, filled };
    });
  }
}

function row(quote: Pick<QuoteRequest, 'id' | 'businessId' | 'organizationId'>, payer: string | null): PartiesFillRow {
  return { quoteRequestId: quote.id, businessId: quote.businessId, organizationId: quote.organizationId, payerOrganizationId: payer };
}
