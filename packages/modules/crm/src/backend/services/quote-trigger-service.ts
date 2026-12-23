import type { EntityManager } from '@mikro-orm/postgresql';
import {
  LANGUAGE_FALLBACK,
  type QuoteRequestRecord,
  type QuoteTriggerOutcome,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import type { CallerOptions, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { messageLanguageOf, type SettingsReadPort } from '@endora-commerce/platform/kernel';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { CrmQuoteOpportunity } from '../entities/crm-quote-opportunity.entity.js';
import { CrmQuoteTriggerMapping } from '../entities/crm-quote-trigger-mapping.entity.js';
import { isQuoteLedMode } from '../domain/quote-led-mode.js';
import { quoteTriggerSentence, quoteTriggerSentenceIn, type QuoteTriggerTranslate } from '../domain/quote-trigger-sentences.js';
import {
  triggerReason,
  triggersOf,
  triggersOwedBy,
  type QuoteEventKind,
  type TriggerQuoteFacts,
  type TriggerReason,
} from '../domain/quote-triggers.js';
import { isClosedToOrderCausedMove, type OpportunityTransitionService } from './opportunity-transition-service.js';
import {
  QuoteTriggerAlreadySettled,
  quoteTriggerOutcomeCommand,
  repeatsLatestSkip,
  settledQuoteTriggerOutcome,
  type QuoteTriggerOutcomeRow,
} from './quote-trigger-outcomes.js';
import { quoteLedSystem } from './quote-led-system.js';

export interface QuoteTriggerServiceDeps {
  emFactory: () => EntityManager;
  commandBus: CommandBus;
  settings: Pick<SettingsReadPort, 'get'>;
  transitions: Pick<OpportunityTransitionService, 'apply'>;
  /** The platform default language's code, `null` when it cannot be read (English then). */
  defaultLanguage: () => Promise<string | null>;
  /** This module's bundle through `_i18n` — the reason sentence's wording (issue #2605). */
  translate: QuoteTriggerTranslate;
  log: { error(context: Record<string, unknown>, message: string): void };
}

/** What a quote event hands the service: the quote's record, read after the event. */
export type TriggerQuoteRecord = Pick<
  QuoteRequestRecord,
  'id' | 'sharedWithCustomer' | 'sharedAt' | 'canceledBy' | 'cancellationReason'
>;

export interface FireOptions {
  /** The quote's facts, for the lost reason (FR-044); absent for a registered trigger. */
  quote?: TriggerQuoteFacts;
  /** A reason the caller supplies (the command port); stored and published as is. */
  reason?: string | null;
  caller?: CallerOptions;
}

/**
 * Applies quote triggers to a quote's Opportunity (`specs/209-quote-led-crm/` FR-040 – FR-048,
 * research R-06). The rules, in order — each one that stops records why, except the first two,
 * which have no Opportunity to record against:
 *
 * 1. the mode is off → `mode_off`;
 * 2. no pair in state `created` for the quote → `no_pairing`;
 * 3. the trigger is settled on the Opportunity already → that outcome again, nothing written;
 * 4. the Opportunity is closed → `ignored_closed` (never reopened);
 * 5. no stage mapped → `unmapped`;
 * 6. the move refused by the graph or a guard → `skipped` with the refusal code;
 * 7. otherwise the move, with cause `quote_trigger`, in one Command with its `applied` row.
 */
export class QuoteTriggerService {
  constructor(private readonly deps: QuoteTriggerServiceDeps) {}

  /**
   * The triggers a quote event fires, applied in order (an approval may be `shared` then
   * `accepted`). The quote is read only once the mode is on and the quote is paired — from its
   * record, never from the event (`load`, `null` when it cannot be seen).
   */
  async onQuoteEvent(
    event: QuoteEventKind,
    quoteRequestId: string,
    load: () => Promise<TriggerQuoteRecord | null>,
  ): Promise<QuoteTriggerOutcome[]> {
    if (!(await isQuoteLedMode(this.deps.settings))) return [];
    const pair = await this.#pair(quoteRequestId);
    if (!pair) return [];
    const quote = await load();
    if (!quote) return [];
    const facts = triggerFacts(quote);
    const outcomes: QuoteTriggerOutcome[] = [];
    let sharedTriggerAt = pair.sharedTriggerAt ?? null;
    for (const trigger of triggersOf(event, facts, { sharedTriggerAt })) {
      const outcome = await this.fire(quote.id, trigger, { quote: facts });
      outcomes.push(outcome);
      if (trigger === 'shared') sharedTriggerAt = new Date();
    }
    return outcomes;
  }

  /**
   * The sweep's catch-up (research R-07): the triggers the quote's **record** owes, applied when
   * the Opportunity has no outcome for them — a handler the best-effort bus dropped. Only the
   * owed triggers after the last one already settled are applied, so a late `shared` never moves
   * an Opportunity back behind an `accepted` that was applied. R-06's rules apply as for an event.
   */
  async catchUp(
    quote: TriggerQuoteRecord & Pick<QuoteRequestRecord, 'status' | 'payerFixedAt'> & Partial<Pick<QuoteRequestRecord, 'approvedAt'>>,
  ): Promise<QuoteTriggerOutcome[]> {
    if (!(await isQuoteLedMode(this.deps.settings))) return [];
    const pair = await this.#pair(quote.id);
    if (!pair?.opportunityId) return [];
    const facts = triggerFacts(quote);
    const owed = triggersOwedBy({
      ...facts,
      status: quote.status,
      payerFixedAt: quote.payerFixedAt ?? null,
      approvedAt: quote.approvedAt ?? null,
    });
    const em = this.deps.emFactory();
    let from = 0;
    for (let index = 0; index < owed.length; index += 1) {
      if (await settledQuoteTriggerOutcome(em, pair.opportunityId, owed[index]!)) from = index + 1;
    }
    const outcomes: QuoteTriggerOutcome[] = [];
    for (const trigger of owed.slice(from)) outcomes.push(await this.fire(quote.id, trigger, { quote: facts }));
    return outcomes;
  }

  async fire(quoteRequestId: string, trigger: string, options: FireOptions = {}): Promise<QuoteTriggerOutcome> {
    if (!(await isQuoteLedMode(this.deps.settings))) return { outcome: 'mode_off' };
    const pair = await this.#pair(quoteRequestId);
    if (!pair?.opportunityId) return { outcome: 'no_pairing' };
    const em = this.deps.emFactory();
    const opportunity = await em.findOne(CrmOpportunity, { id: pair.opportunityId });
    if (!opportunity) return { outcome: 'no_pairing' };
    const opportunityId = opportunity.id;

    const settled = await settledQuoteTriggerOutcome(em, opportunityId, trigger);
    if (settled) return asOutcome(opportunityId, settled.outcome, settled.targetStatusCode);

    const row = (outcome: QuoteTriggerOutcomeRow['outcome'], targetStatusCode: string | null, detail?: string) =>
      this.#record({ opportunityId, quoteRequestId, triggerCode: trigger, outcome, targetStatusCode, detail: detail ?? null });

    if (opportunity.closedAt || opportunity.closedKind) return row('ignored_closed', null);
    const mapping = await em.findOne(CrmQuoteTriggerMapping, { triggerCode: trigger });
    if (!mapping) return row('unmapped', null);
    const to = mapping.opportunityStatusCode;
    // Already at the mapped stage: settled, with nothing to move.
    if (opportunity.statusCode === to) return row('applied', to);

    const reason = await this.#reason(trigger, options);
    try {
      await this.deps.transitions.apply(
        opportunityId,
        to,
        {
          cause: 'quote_trigger',
          reason: reason.published,
          quoteTrigger: {
            quoteRequestId,
            trigger,
            storedReason: reason.stored,
            storedReasonIsSentence: reason.storedSentence,
            reasonKind: reason.kind,
          },
          caller: options.caller,
        },
        quoteLedSystem,
      );
      return { outcome: 'applied', opportunityId, to };
    } catch (error) {
      if (error instanceof QuoteTriggerAlreadySettled) {
        const now = await settledQuoteTriggerOutcome(this.deps.emFactory(), opportunityId, trigger);
        return now ? asOutcome(opportunityId, now.outcome, now.targetStatusCode) : { outcome: 'no_pairing' };
      }
      if (isClosedToOrderCausedMove(error)) return row('ignored_closed', null);
      if (error instanceof HttpError && error.code && error.statusCode < 500) {
        // The same refusal as last time (the catch-up asks again every tick): nothing new to record.
        if (await repeatsLatestSkip(this.deps.emFactory(), opportunityId, trigger, to, error.code)) {
          return { outcome: 'skipped', opportunityId, code: error.code };
        }
        this.deps.log.error(
          { err: error, opportunityId, quoteRequestId, trigger, to, code: error.code, details: error.details },
          'crm: a quote trigger’s move was refused; recorded as skipped',
        );
        return row('skipped', to, error.code);
      }
      throw error;
    }
  }

  async #pair(quoteRequestId: string): Promise<CrmQuoteOpportunity | null> {
    const pair = await this.deps.emFactory().findOne(CrmQuoteOpportunity, { quoteRequestId });
    return pair && pair.state === 'created' && pair.opportunityId ? pair : null;
  }

  async #record(row: QuoteTriggerOutcomeRow): Promise<QuoteTriggerOutcome> {
    const written = await this.deps.commandBus.run(quoteTriggerOutcomeCommand(row));
    if (!written) {
      const settled = await settledQuoteTriggerOutcome(this.deps.emFactory(), row.opportunityId, row.triggerCode);
      if (settled) return asOutcome(row.opportunityId, settled.outcome, settled.targetStatusCode);
    }
    return asOutcome(row.opportunityId, row.outcome, row.targetStatusCode, row.detail ?? undefined);
  }

  async #reason(trigger: string, options: FireOptions): Promise<TriggerReason> {
    const supplied = options.reason?.trim() ? options.reason.trim() : null;
    // The default language's translation language while it is enabled, else English (#2605).
    let language: TranslationLanguage = LANGUAGE_FALLBACK;
    try {
      language = messageLanguageOf(await this.deps.defaultLanguage());
    } catch (error) {
      this.deps.log.error({ err: error, trigger }, 'crm: the default language could not be read; English sentence used');
    }
    let sentence: string | null;
    try {
      sentence = await quoteTriggerSentenceIn(trigger, language, this.deps.translate);
    } catch (error) {
      this.deps.log.error({ err: error, trigger, language }, 'crm: the reason sentence could not be translated; built-in sentence used');
      sentence = quoteTriggerSentence(trigger, language);
    }
    // SEC-1 = A: a rejection's text is never published, whoever supplies it.
    if (supplied !== null && trigger === 'rejected') {
      return { stored: supplied, storedSentence: false, published: null, kind: 'customer_rejection' };
    }
    if (supplied !== null) return { stored: supplied, storedSentence: false, published: supplied, kind: 'trigger' };
    if (!options.quote) {
      return { stored: sentence, storedSentence: sentence !== null, published: sentence, kind: 'trigger' };
    }
    return triggerReason(trigger, options.quote, sentence);
  }
}

/** The facts the derivation reads, from the quote's record. */
export function triggerFacts(quote: TriggerQuoteRecord): TriggerQuoteFacts {
  return {
    sharedWithCustomer: quote.sharedWithCustomer,
    sharedAt: quote.sharedAt ?? null,
    canceledBy: quote.canceledBy ?? null,
    cancellationReason: quote.cancellationReason ?? null,
  };
}

function asOutcome(
  opportunityId: string,
  outcome: QuoteTriggerOutcomeRow['outcome'],
  to: string | null,
  code?: string,
): QuoteTriggerOutcome {
  switch (outcome) {
    case 'applied':
      return { outcome, opportunityId, to: to ?? '' };
    case 'skipped':
      return { outcome, opportunityId, code: code ?? 'refused' };
    default:
      return { outcome };
  }
}
