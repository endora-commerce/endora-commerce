import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  isUuidShape,
  RFQ_PARTIES_CHANGED_EVENT,
  type AdminChangeQuoteRequestParties,
  type RfqPartiesChangedEvent,
} from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import type { EventBase } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { adminCanSeeOrganization, isPlatformWideScope } from '../services/admin-org-visibility.js';
import { partyChangeEvent, partyChangeRefusal, type PartyChangeFacts, type PartyRow } from '../services/party-rules.js';
import { lockUnchangedRow } from '../services/transition-lock.js';
import { assertNotSuperseded } from '../services/superseded-guard.js';
import { assertAssigneeEligible } from '../services/assignee-eligibility.js';
import type { PartyCandidatesService } from '../services/party-candidates-service.js';
import type { QuoteRequestAdminCommandDeps, QuoteRequestWriteOptions } from './quote-request-admin-commands.js';

/**
 * `quote_request.change_parties` — the operator changes a quote's contact, branch or payer
 * (`specs/199-quote-request-parties/` research R-06, contracts/admin-api.md §3; FR-009, FR-009a,
 * FR-011, FR-013). A Command on the bus, so the change is audited by the bus (Principle XIII).
 * It creates no revision: a party is not quote content.
 *
 * The rules are the pure `partyChangeRefusal` (`party-rules.ts`); this Command reads the facts it
 * judges — the branch after the change, its payer candidates and channel, the contact after the
 * change and the stored contact — and writes what the rules allow:
 *
 * - the row, its `version` moved;
 * - `parties-changed`, or `parties-filled` for a write that only fills an empty payer
 *   (data-model §2), naming each changed party as `{ before, after }` ids;
 * - on a shared quote whose contact changed (a customer request before its first response
 *   included, and the P7 = A hand-over of an `Approved` quote), the `prepared` notification
 *   for the new contact alone (contracts/admin-api.md §3). The previous contact is told nothing.
 *
 * A body that names only what is stored writes nothing: no entry, no version, no audit row.
 *
 * Order: the operator's reach on the stored branch (404) → the version → the new branch, which
 * must exist and be reachable (404) → the rules → the row lock.
 */

export type ChangePartiesDeps = Pick<
  QuoteRequestAdminCommandDeps,
  | 'salesRepAssignment'
  | 'quoteVisibility'
  | 'isPlatformAdmin'
  | 'eventService'
  | 'notificationService'
  | 'revisionService'
  | 'channelMembership'
  | 'assigneeEligibility'
> & { readonly partyCandidates: Pick<PartyCandidatesService, 'resolve' | 'contactFacts'> };

export interface ChangeQuoteRequestPartiesInput extends QuoteRequestWriteOptions {
  readonly quoteRequestId: string;
  readonly body: AdminChangeQuoteRequestParties;
}

const notFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');
const branchNotFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');

function partyRow(quote: QuoteRequest): PartyRow {
  return {
    status: quote.status,
    sharedWithCustomer: quote.sharedWithCustomer,
    organizationId: quote.organizationId,
    customerAccountId: quote.customerAccountId,
    payerOrganizationId: quote.payerOrganizationId ?? null,
    payerFixedAt: quote.payerFixedAt ?? null,
  };
}

/** A live member of the branch (D2): an account of the branch itself that was not deleted. */
export function isBranchMember(facts: { readonly relation: 'branch' | 'head_office' | 'none'; readonly eligibility: string }): boolean {
  return facts.relation === 'branch' && facts.eligibility !== 'inactive';
}

/**
 * The audit state: the payer by id and the version — structure, never values
 * (`specs/conventions/audit-state.md`). The branch and the contact are the quote's own tenant
 * anchor (§2), so a change of either is named in `changedFields`, never recorded by id. The
 * payer is another record, named by id.
 */
function auditState(row: PartyRow, version: number): Record<string, unknown> {
  return { payerOrganizationId: row.payerOrganizationId, version };
}

const PARTY_FIELDS = ['customerAccountId', 'organizationId', 'payerOrganizationId'] as const;

/** The after-state of a party write: {@link auditState} and the sorted names of the parties that changed. */
function auditStateAfter(before: PartyRow, after: PartyRow, version: number): Record<string, unknown> {
  return {
    ...auditState(after, version),
    changedFields: PARTY_FIELDS.filter((field) => before[field] !== after[field]),
  };
}

/**
 * `rfq.parties_changed.v1` (`specs/209-quote-led-crm/` A-1, FR-019) — ids only, in-process, not
 * offered to webhooks; sent after commit by the Command that wrote the change, never for a no-op.
 */
function partiesChanged(
  quoteRequestId: string,
  organizationId: string,
  previousOrganizationId: string,
  changed: RfqPartiesChangedEvent['changed'],
): CommandEvent {
  const payload: RfqPartiesChangedEvent = {
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    rfqId: quoteRequestId,
    organizationId,
    previousOrganizationId,
    changed,
  };
  return { eventName: RFQ_PARTIES_CHANGED_EVENT, payload: payload as EventBase };
}

export function makeChangeQuoteRequestPartiesCommand(
  deps: ChangePartiesDeps,
  input: ChangeQuoteRequestPartiesInput,
): Command<QuoteRequest> {
  // Set only when the Command wrote a change; read by `event` after the commit.
  let announced: CommandEvent | undefined;
  return {
    action: 'quote_request.change_parties',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...(input.extensions ? { extensions: input.extensions } : {}),
    // Issue #2672 — the caller's code is the entry's own column, never a key of the state.
    ...(input.source !== undefined ? { callerSource: input.source } : {}),
    event: () => announced,
    run: async ({ em }) => {
      const reaches = (organizationId: string) =>
        adminCanSeeOrganization(
          deps.salesRepAssignment,
          input.operator.adminUserId,
          organizationId,
          deps.isPlatformAdmin ?? isPlatformWideScope,
        );
      if (!isUuidShape(input.quoteRequestId)) throw notFound();
      const quote = await em.findOne(QuoteRequest, { id: input.quoteRequestId });
      if (!quote || !(await reaches(quote.organizationId)) || !(await deps.quoteVisibility.sees(quote))) throw notFound();
      // `specs/219-quote-base-document/` (FR-054) — after visibility, before the version; asked
      // again under the row lock below.
      assertNotSuperseded(quote);
      if (input.expectedVersion !== null && quote.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
      }

      const row = partyRow(quote);
      const change = input.body;
      // A body that names only what is stored writes nothing — no entry, no version, no audit
      // row (fix round item 3) — and reads nothing more.
      const eventType = partyChangeEvent(row, change);
      if (eventType === null) return { result: quote, skipAudit: true };
      const branchId = change.organizationId ?? row.organizationId;
      const contactId = change.customerAccountId ?? row.customerAccountId;
      const branchChanges = branchId !== row.organizationId;
      if (branchChanges && !(await reaches(branchId))) throw branchNotFound();

      const parties = await deps.partyCandidates.resolve(branchId, quote.salesChannelId ?? null);
      if (parties === null && branchChanges) throw branchNotFound();
      // Both accounts are read under the system scope (fix round, blocker 1).
      const [contact, stored] = await Promise.all([
        deps.partyCandidates.contactFacts(contactId, branchId),
        deps.partyCandidates.contactFacts(row.customerAccountId, row.organizationId),
      ]);
      const channelId = quote.salesChannelId ?? null;
      const facts: PartyChangeFacts = {
        candidates: parties?.candidates.map((candidate) => candidate.organizationId) ?? [],
        branchOnChannel:
          !branchChanges ||
          channelId === null ||
          (await deps.channelMembership.listChannelsForEntity('organization', branchId)).some(
            (channel) => channel.id === channelId && channel.active,
          ),
        contactEligibility: contact.eligibility,
        // P7 = A, widened by decision D2 (checkpoint A): any stored contact that is not a live
        // member of the branch — a head-office account, one who left the tree, a deleted one —
        // opens the hand-over. A blocked branch member is still a member.
        storedContactInBranch: isBranchMember(stored),
        contactInBranch: contact.relation === 'branch',
      };
      const refusal = partyChangeRefusal(row, change, facts);
      if (refusal) throw refusal;
      // Fix round item 8 (coordinator decision): the assignee must still reach the quote after a
      // branch change, as `quote_request.assign` asks; else the operator reassigns first.
      if (branchChanges && quote.assignedAdminUserId) {
        await assertAssigneeEligible(deps.assigneeEligibility, quote.assignedAdminUserId, branchId);
      }

      await lockUnchangedRow(em, quote, { refuseSuperseded: true });
      // `specs/219-quote-base-document/` T020 (FR-009, Q-B) — a quote with a base, or with derived
      // quotes whatever their status, keeps its buyer Organization: a link never crosses
      // Organizations. Read after the row lock, in a statement of its own: creating a quote based
      // on this one holds `for share` on this row, so its insert has committed, and is seen, by now.
      // After the visibility check, so a quote the caller cannot see stays the `404` above.
      if (branchChanges && (await hasChainLink(em, quote))) {
        throw new HttpError(
          409,
          ERROR_CODES.RFQ_BASE_QUOTE_ORGANIZATION_FIXED,
          'The buyer of a quote based on another one cannot be changed. Start a new quote instead.',
        );
      }
      const before = auditState(row, quote.version);
      const payload: Record<string, unknown> = { type: eventType };
      if (contactId !== row.customerAccountId) {
        payload['contact'] = { before: row.customerAccountId, after: contactId };
        quote.customerAccountId = contactId;
      }
      if (branchChanges) {
        payload['branch'] = { before: row.organizationId, after: branchId };
        quote.organizationId = branchId;
      }
      if (change.payerOrganizationId !== undefined && change.payerOrganizationId !== row.payerOrganizationId) {
        payload['payer'] = { before: row.payerOrganizationId, after: change.payerOrganizationId };
        quote.payerOrganizationId = change.payerOrganizationId;
      }
      quote.version += 1;

      const revision = await deps.revisionService.byNumber(quote.id, quote.currentRevisionNumber);
      const entry = await deps.eventService.append(
        {
          quoteRequestId: quote.id,
          eventType,
          actor: { adminUserId: input.operator.adminUserId, roleLabel: input.operator.roleLabel },
          payload,
          revisionId: revision?.id ?? null,
        },
        em,
      );
      if (quote.sharedWithCustomer && payload['contact'] !== undefined) {
        await deps.notificationService.record(em, {
          change: 'prepared',
          sourceEvent: entry,
          rfq: quote,
          actor: null,
          contactOnly: true,
        });
      }
      await em.flush();

      const changed: RfqPartiesChangedEvent['changed'] = [];
      if (payload['contact'] !== undefined) changed.push('contact');
      if (payload['branch'] !== undefined) changed.push('branch');
      if (payload['payer'] !== undefined) changed.push('payer');
      if (changed.length > 0) announced = partiesChanged(quote.id, quote.organizationId, row.organizationId, changed);
      const after = auditStateAfter(row, partyRow(quote), quote.version);
      return {
        result: quote,
        before,
        after,
      };
    },
  };
}

/** {@link makeFillQuoteRequestPartiesCommand}'s reads and writes. */
export type FillPartiesDeps = Pick<QuoteRequestAdminCommandDeps, 'eventService' | 'revisionService'> & {
  readonly partyCandidates: Pick<PartyCandidatesService, 'resolve'>;
};

/**
 * Why a fill leaves a quote's payer as it is (checkpoint A review): a payer some other write set
 * meanwhile, a branch that no longer exists, several payer links (no preset; the operator picks),
 * or a quote replaced by a newer one (`specs/219-quote-base-document/` FR-057: final, nothing more
 * is written on it).
 */
export type FillPartiesSkip = 'payer_set' | 'branch_not_found' | 'several_payer_links' | 'superseded';

/** What one fill did: the payer it set, or `null` and why it set none. */
export interface FillPartiesResult {
  readonly quoteRequestId: string;
  readonly payerOrganizationId: string | null;
  readonly skipped: FillPartiesSkip | null;
}

/**
 * `quote_request.fill_parties` — the one-time fill of a quote that exists at the upgrade
 * (`specs/199-quote-request-parties/` FR-013, research R-14, data-model I-3; T041). The branch and
 * contact are the quote's own columns already; this sets the empty payer to the branch's preset
 * (FR-001: one linked payer; else the root or the branch when no link exists), read from the tree
 * and the payer links of the day of the fill.
 *
 * - A system actor: the `parties-filled` entry names no administrator.
 * - No notification (R2-3): nobody is told about a fill.
 * - Idempotent: a payer already set, or a branch with several links (no preset), writes nothing
 *   — no entry, no version, no audit row.
 * - It sets nothing but the payer (I-3); an open shared row keeps its later freeze.
 */
export function makeFillQuoteRequestPartiesCommand(
  deps: FillPartiesDeps,
  input: { readonly quoteRequestId: string },
): Command<FillPartiesResult> {
  const nothing = (skipped: FillPartiesSkip): FillPartiesResult => ({ quoteRequestId: input.quoteRequestId, payerOrganizationId: null, skipped });
  let announced: CommandEvent | undefined;
  return {
    action: 'quote_request.fill_parties',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    event: () => announced,
    run: async ({ em }) => {
      if (!isUuidShape(input.quoteRequestId)) throw notFound();
      const quote = await em.findOne(QuoteRequest, { id: input.quoteRequestId });
      if (!quote) throw notFound();
      if (quote.status === 'Superseded') return { result: nothing('superseded'), skipAudit: true };
      if ((quote.payerOrganizationId ?? null) !== null) return { result: nothing('payer_set'), skipAudit: true };
      const resolved = await deps.partyCandidates.resolve(quote.organizationId, quote.salesChannelId ?? null);
      if (resolved === null) return { result: nothing('branch_not_found'), skipAudit: true };
      const preset = resolved.preset;
      if (preset === null) return { result: nothing('several_payer_links'), skipAudit: true };

      await lockUnchangedRow(em, quote);
      const stored = partyRow(quote);
      const before = auditState(stored, quote.version);
      quote.payerOrganizationId = preset;
      quote.version += 1;
      const revision = await deps.revisionService.byNumber(quote.id, quote.currentRevisionNumber);
      await deps.eventService.append(
        {
          quoteRequestId: quote.id,
          eventType: 'parties-filled',
          actor: { roleLabel: 'System' },
          payload: { type: 'parties-filled', payer: { before: null, after: preset } },
          revisionId: revision?.id ?? null,
        },
        em,
      );
      await em.flush();
      announced = partiesChanged(quote.id, quote.organizationId, quote.organizationId, ['payer']);
      return {
        result: { quoteRequestId: quote.id, payerOrganizationId: preset, skipped: null },
        before,
        after: auditStateAfter(stored, partyRow(quote), quote.version),
      };
    },
  };
}

/**
 * `specs/219-quote-base-document/` — whether `quote` has a base quote or is the base of another.
 * The derived side is read by `quote_requests_base_idx`, past the caller's tenant filter: a link to
 * a quote the caller cannot see still fixes the branch, and nothing about it is answered.
 */
async function hasChainLink(em: EntityManager, quote: QuoteRequest): Promise<boolean> {
  const rows = (await em
    .getConnection()
    .execute(
      `select "base_quote_request_id" as "base",
              exists (select 1 from "quote_requests" d where d."base_quote_request_id" = q."id") as "derived"
         from "quote_requests" q where q."id" = ?`,
      [quote.id],
    )) as Array<{ base: string | null; derived: boolean }>;
  return rows[0] !== undefined && (rows[0].base !== null || rows[0].derived);
}
