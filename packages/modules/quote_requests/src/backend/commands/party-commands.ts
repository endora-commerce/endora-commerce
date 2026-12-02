import { ERROR_CODES, isUuidShape, type AdminChangeQuoteRequestParties } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { adminCanSeeOrganization, isPlatformWideScope } from '../services/admin-org-visibility.js';
import { partyChangeEvent, partyChangeRefusal, type PartyChangeFacts, type PartyRow } from '../services/party-rules.js';
import { recipientEligibility } from '../services/recipient-eligibility.js';
import { lockUnchangedRow } from '../services/transition-lock.js';
import type { QuoteRequestAdminCommandDeps, QuoteRequestWriteOptions } from './quote-request-admin-commands.js';

/**
 * `quote_request.change_parties` — the operator changes a quote's contact, branch or payer
 * (`specs/194-quote-request-parties/` research R-06, contracts/admin-api.md §3; FR-009, FR-009a,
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
 * A body that names only what is stored writes nothing: no entry, no version.
 *
 * Order: the operator's reach on the stored branch (404) → the version → the new branch, which
 * must exist and be reachable (404) → the rules → the row lock.
 */

export type ChangePartiesDeps = Pick<
  QuoteRequestAdminCommandDeps,
  | 'salesRepAssignment'
  | 'isPlatformAdmin'
  | 'eventService'
  | 'notificationService'
  | 'revisionService'
  | 'channelMembership'
  | 'customerAccounts'
  | 'partyCandidates'
>;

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

/** The audit state: ids and the version — structure, never values (`specs/conventions/audit-state.md`). */
function auditState(row: PartyRow, version: number): Record<string, unknown> {
  return {
    organizationId: row.organizationId,
    customerAccountId: row.customerAccountId,
    payerOrganizationId: row.payerOrganizationId,
    version,
  };
}

export function makeChangeQuoteRequestPartiesCommand(
  deps: ChangePartiesDeps,
  input: ChangeQuoteRequestPartiesInput,
): Command<QuoteRequest> {
  return {
    action: 'quote_request.change_parties',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...(input.extensions ? { extensions: input.extensions } : {}),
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
      if (!quote || !(await reaches(quote.organizationId))) throw notFound();
      if (input.expectedVersion !== null && quote.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
      }

      const row = partyRow(quote);
      const change = input.body;
      const branchId = change.organizationId ?? row.organizationId;
      const contactId = change.customerAccountId ?? row.customerAccountId;
      const branchChanges = branchId !== row.organizationId;
      if (branchChanges && !(await reaches(branchId))) throw branchNotFound();

      const parties = await deps.partyCandidates.resolve(branchId, quote.salesChannelId ?? null);
      if (parties === null && branchChanges) throw branchNotFound();
      const [contact, storedContact] = await Promise.all([
        deps.customerAccounts.findById(contactId),
        contactId === row.customerAccountId ? null : deps.customerAccounts.findById(row.customerAccountId),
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
        contactEligibility: recipientEligibility(contact, branchId, parties?.rootId ?? branchId),
        // P7 = A: a stored contact that cannot be read counts as a branch member, so the
        // hand-over exception never opens on what is not known.
        storedContactInBranch:
          contactId === row.customerAccountId
            ? contact === null || contact.organizationId === row.organizationId
            : storedContact === null || storedContact.organizationId === row.organizationId,
        contactInBranch: contact !== null && contact.organizationId === branchId,
      };
      const refusal = partyChangeRefusal(row, change, facts);
      if (refusal) throw refusal;

      const eventType = partyChangeEvent(row, change);
      if (eventType === null) return { result: quote };

      await lockUnchangedRow(em, quote);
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

      const after = auditState(partyRow(quote), quote.version);
      return {
        result: quote,
        before,
        after: input.source === undefined ? after : { ...after, source: input.source },
      };
    },
  };
}
