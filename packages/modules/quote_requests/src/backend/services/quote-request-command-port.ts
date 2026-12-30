import type { EntityManager } from '@mikro-orm/postgresql';
import {
  adminApproveQuoteRequestSchema,
  adminAssignQuoteRequestSchema,
  adminCancelQuoteRequestSchema,
  adminCreateQuoteRequestSchema,
  adminPatchQuoteRequestSchema,
  aggregateCommandSourceSchema,
  ERROR_CODES,
  quoteRequestPdfSendRequestSchema,
  canonicalUuidSchema,
  uuidSchema,
  type AdminApproveQuoteRequest,
  type AdminCreateQuoteRequest,
  type AdminPatchQuoteRequest,
  type AggregateCommandOptions,
  type CustomFieldMerge,
  type HandoverJournal,
  type HandoverMoveResult,
  type QuoteRequestCommandPort,
  type QuoteRequestPdfSendRequest,
  type QuoteRequestPdfSendResult,
  type QuoteRequestRecord,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { z } from 'zod';
import {
  makeApproveQuoteRequestCommand,
  makeAssignQuoteRequestCommand,
  makeCancelQuoteRequestCommand,
  makeCreateOnBehalfCommand,
  makeModifyQuoteRequestCommand,
  makeSetQuoteRequestCustomFieldValuesCommand,
  type QuoteRequestOperator,
} from '../commands/quote-request-admin-commands.js';
import { makeReassignQuoteRequestCommand } from '../commands/reassign-quote-request-command.js';
import type { QuoteRequestDocumentService } from '../document/document-service.js';
import { toQuoteRequestRecord } from './quote-request-read-port.js';
import type { RfqAdminService } from './rfq-admin-service.js';

/**
 * `quoteRequestCommandPort` (issue #1824, `specs/186-aggregate-ports/` US5) —
 * the QuoteRequest aggregate's write port. The contract and its refusals are
 * `QuoteRequestCommandPort` in `@endora-commerce/contracts`.
 *
 * **It checks no permission.** The caller is the gate. Each method parses its
 * input with the admin route's schema, builds the Command from the factory the
 * route's service builds it from (`commands/quote-request-admin-commands.ts`)
 * and runs it through `RfqAdminService.runWrite` — the route's own runner, which
 * also wakes the notification delivery after the commit of a write that
 * records notifications — so the audit entry, the history, the notifications
 * and the event cannot differ between the two.
 * `sendDocument` is the quote PDF route's `QuoteRequestDocumentService.send`.
 *
 * `specs/192-quote-request-draft-share/` (owner decision 2026-11-26) — a quote
 * `create` makes starts unshared, as the admin route's does: nothing is
 * recorded for its customer and no delivery is woken, and `update` and
 * `cancel` of an unshared quote tell the customer nothing. There is no
 * `share`: an operator shares the quote in the Admin UI.
 *
 * The operator the history names is the ambient one: the administrator of the
 * tenant context, with the label the admin routes show, else the system
 * (`'System'`, as the order-completion reactor and the carry receiver write).
 *
 * Spec 202 (FR-095, research R-25 decision 1) — every method resolves that
 * operator as its **first** statement, before it parses its input: a customer
 * context is refused `403 FORBIDDEN` there (`command-port-operator.ts`), so it
 * learns nothing — not even whether its input was well formed.
 */

export interface QuoteRequestCommandServiceDeps {
  /** The admin service, read per call: the module handle builds it when the module composes. */
  readonly admin: () => Pick<RfqAdminService, 'commandDeps' | 'runWrite'>;
  readonly documents: () => Pick<QuoteRequestDocumentService, 'send'>;
  /** Who the ambient tenant context says is writing. Throws with no tenant context. */
  readonly operator: () => Promise<QuoteRequestOperator>;
}

/** `assign`'s input: the route's body, where a `null` id clears the assignee. */
const assignInputSchema = adminAssignQuoteRequestSchema.extend({ adminUserId: uuidSchema.nullable() });

/**
 * `reassign`'s ids, refused as the route's body would refuse them and read lower-case as it reads
 * them: the Command compares holders as strings, so an id in another case would name another person.
 */
const reassignInputSchema = z.object({
  toAdminUserId: canonicalUuidSchema,
  operationId: canonicalUuidSchema,
  expectedAdminUserId: canonicalUuidSchema.nullable(),
  orUnassigned: z.boolean().optional(),
  requireOpen: z.boolean().optional(),
});

export class QuoteRequestCommandService implements QuoteRequestCommandPort {
  constructor(private readonly deps: QuoteRequestCommandServiceDeps) {}

  async create(input: AdminCreateQuoteRequest, options: AggregateCommandOptions = {}): Promise<QuoteRequestRecord> {
    const operator = await this.deps.operator();
    const body = adminCreateQuoteRequestSchema.parse(input);
    const write = this.#options(operator, options);
    const admin = this.deps.admin();
    // `specs/192-quote-request-draft-share/` (FR-005) — unshared, nothing recorded for the customer: no kick.
    // `specs/199-quote-request-parties/` FR-016 (PQ-2 = B) — the port's caller kind: several payer
    // links and no payer named give a draft with an empty payer, which the share then refuses
    // until an operator picks one. Set here, on the Command's input, not on the public options.
    const rfq = await admin.runWrite(makeCreateOnBehalfCommand(admin.commandDeps, { ...write, body, allowEmptyPayer: true }), {
      notifies: false,
    });
    return toQuoteRequestRecord(rfq);
  }

  async update(
    id: string,
    patch: AdminPatchQuoteRequest,
    options: AggregateCommandOptions = {},
  ): Promise<QuoteRequestRecord> {
    const operator = await this.deps.operator();
    const body = adminPatchQuoteRequestSchema.parse(patch);
    const write = this.#options(operator, options);
    const admin = this.deps.admin();
    const rfq = await admin.runWrite(
      makeModifyQuoteRequestCommand(admin.commandDeps, { ...write, quoteRequestId: id, body }),
      { notifies: true },
    );
    return toQuoteRequestRecord(rfq);
  }

  async setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options: AggregateCommandOptions = {},
  ): Promise<QuoteRequestRecord> {
    const operator = await this.deps.operator();
    const write = this.#options(operator, options);
    const admin = this.deps.admin();
    const rfq = await admin.runWrite(
      makeSetQuoteRequestCustomFieldValuesCommand({
        ...write,
        quoteRequestId: id,
        merge,
        salesRepAssignment: admin.commandDeps.salesRepAssignment,
        quoteVisibility: admin.commandDeps.quoteVisibility,
      }),
      { notifies: false },
    );
    return toQuoteRequestRecord(rfq);
  }

  async assign(
    id: string,
    input: { adminUserId: string | null },
    options: AggregateCommandOptions = {},
  ): Promise<QuoteRequestRecord> {
    const operator = await this.deps.operator();
    const { adminUserId } = assignInputSchema.parse(input);
    const write = this.#options(operator, options);
    const admin = this.deps.admin();
    const rfq = await admin.runWrite(
      makeAssignQuoteRequestCommand(admin.commandDeps, { ...write, quoteRequestId: id, adminUserId }),
      { notifies: false },
    );
    return toQuoteRequestRecord(rfq);
  }

  async reassign<EM = unknown>(
    id: string,
    input: {
      toAdminUserId: string;
      operationId: string;
      expectedAdminUserId: string | null;
      orUnassigned?: boolean;
      requireOpen?: boolean;
      journal?: HandoverJournal<EM>;
    },
    options: AggregateCommandOptions = {},
  ): Promise<HandoverMoveResult> {
    const operator = await this.deps.operator();
    const parsed = reassignInputSchema.parse(input);
    const { source, extensions } = this.#options(operator, options);
    const admin = this.deps.admin();
    const answer = await admin.runWrite(
      makeReassignQuoteRequestCommand(admin.commandDeps, {
        operator,
        source,
        extensions,
        quoteRequestId: id,
        ...parsed,
        // The one EntityManager this port's Commands run on is MikroORM's: `EM` is how a caller
        // outside this package names it without an `@mikro-orm` import in contracts.
        journal: input.journal as HandoverJournal<EntityManager> | undefined,
      }),
      { notifies: false },
    );
    return answer.outcome === 'skipped' ? { outcome: 'skipped', reason: answer.reason } : { outcome: answer.outcome };
  }

  async approve(
    id: string,
    input: AdminApproveQuoteRequest,
    options: AggregateCommandOptions = {},
  ): Promise<QuoteRequestRecord> {
    const operator = await this.deps.operator();
    const { note } = adminApproveQuoteRequestSchema.parse(input ?? {});
    const write = this.#options(operator, options);
    const admin = this.deps.admin();
    const rfq = await admin.runWrite(
      makeApproveQuoteRequestCommand(admin.commandDeps, { ...write, quoteRequestId: id, note }),
      { notifies: true },
    );
    return toQuoteRequestRecord(rfq);
  }

  async cancel(
    id: string,
    input: { reason: string | null },
    options: AggregateCommandOptions = {},
  ): Promise<QuoteRequestRecord> {
    const operator = await this.deps.operator();
    const { reason } = adminCancelQuoteRequestSchema.parse({ reason: input?.reason ?? undefined });
    const write = this.#options(operator, options);
    const admin = this.deps.admin();
    const rfq = await admin.runWrite(
      makeCancelQuoteRequestCommand(admin.commandDeps, { ...write, quoteRequestId: id, reason }),
      { notifies: true },
    );
    return toQuoteRequestRecord(rfq);
  }

  async sendDocument(
    id: string,
    input: QuoteRequestPdfSendRequest,
    options: AggregateCommandOptions = {},
  ): Promise<QuoteRequestPdfSendResult> {
    const operator = await this.deps.operator();
    const body = quoteRequestPdfSendRequestSchema.parse(input);
    // Sending never touches the offer: no version to compare.
    const { source, extensions } = this.#options(operator, options);
    return this.deps.documents().send(operator, id, body, { source, extensions });
  }

  /**
   * The options as the Commands take them, with the operator the method
   * resolved first. An invalid `source` is refused before anything is read or
   * written — but after the caller is decided (spec 202 FR-095).
   */
  #options(
    operator: QuoteRequestOperator,
    options: AggregateCommandOptions,
  ): {
    operator: QuoteRequestOperator;
    expectedVersion: number | null;
    source: string | undefined;
    extensions: Readonly<Record<string, unknown>> | undefined;
  } {
    if (options.source !== undefined && !aggregateCommandSourceSchema.safeParse(options.source).success) {
      throw new HttpError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        'source must be a lower-case code of at most 64 characters.',
        [{ path: 'source', issue: 'invalid_format' }],
      );
    }
    return {
      operator,
      expectedVersion: options.expectedVersion ?? null,
      source: options.source,
      extensions: options.extensions,
    };
  }
}
