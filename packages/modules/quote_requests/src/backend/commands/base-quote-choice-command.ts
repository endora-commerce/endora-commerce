import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, OPEN_QUOTE_REQUEST_STATUSES, isUuidShape, type BaseQuoteOnShare, type SalesRepAssignmentPort } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { adminCanSeeOrganization, isPlatformWideScope } from '../services/admin-org-visibility.js';
import type { QuoteVisibility } from '../services/quote-visibility.js';
import { lockUnchangedRow } from '../services/transition-lock.js';

export interface SetBaseQuoteChoiceInput {
  readonly quoteRequestId: string;
  readonly onShare: BaseQuoteOnShare;
  /** `If-Match`, when the caller sent one. */
  readonly expectedVersion: number | null;
  readonly adminUserId: string | null;
}

export interface SetBaseQuoteChoiceDeps {
  readonly salesRepAssignment: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>;
  /** The module's visibility setting (`specs/222-quote-request-visibility/`), beside the reach. */
  readonly quoteVisibility: Pick<QuoteVisibility, 'sees'>;
  /** Whether the ambient scope reaches every organisation. Injectable for a unit test only. */
  readonly isPlatformAdmin?: () => boolean;
}

const notFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');
const unavailable = (): HttpError =>
  new HttpError(409, ERROR_CODES.RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE, 'The base quote is already closed; there is nothing to choose.');
const OPEN = new Set<string>(OPEN_QUOTE_REQUEST_STATUSES);

/**
 * `quote_request.set_base_quote_choice` — what sharing a derived draft B will do to its base quote A
 * (`specs/219-quote-base-document/` FR-053, research R-11, contracts/admin-api.md §3).
 *
 * Allowed while B is an open, unshared operator draft and A is open. The refusals, in this order,
 * each writing nothing: B unknown or out of reach `404`; B shared `RFQ_ALREADY_SHARED`; B not an open
 * draft `RFQ_NOT_QUOTED`; B without a base `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE`; A out of the caller's
 * reach the unknown id's `404`, asked **before** A's status so that status is never told; A closed, or
 * of another Organization (a merge half-way), `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE`; a stale `If-Match`
 * `VERSION_CONFLICT`.
 *
 * Bumps B's `version` under its row lock (`lockUnchangedRow`): a share that read the old choice and
 * then waits on B's row sees the new version. No revision, no history entry. Not hookable, not
 * reversible. The audit state is the code before and after, and the version (audit-state.md list 1).
 */
export function makeSetBaseQuoteChoiceCommand(input: SetBaseQuoteChoiceInput, deps: SetBaseQuoteChoiceDeps): Command<QuoteRequest> {
  return {
    action: 'quote_request.set_base_quote_choice',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    run: async ({ em }) => {
      const reaches = (organizationId: string) =>
        adminCanSeeOrganization(deps.salesRepAssignment, input.adminUserId, organizationId, deps.isPlatformAdmin ?? isPlatformWideScope);
      if (!isUuidShape(input.quoteRequestId)) throw notFound();
      const quote = await em.findOne(QuoteRequest, { id: input.quoteRequestId });
      if (!quote || !(await reaches(quote.organizationId)) || !(await deps.quoteVisibility.sees(quote))) throw notFound();
      if (quote.sharedWithCustomer) {
        throw new HttpError(409, ERROR_CODES.RFQ_ALREADY_SHARED, 'Quote Request is already shared with its customer.');
      }
      if (quote.status !== 'Created from admin') {
        throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'The choice can be changed on an open draft only.');
      }
      if (!quote.baseQuoteRequestId) throw unavailable();
      const base = await readBase(em, quote.baseQuoteRequestId);
      // A base this administrator may not open — out of reach, or hidden by `quote_requests.visibility`
      // — answers as an unknown quote: no choice exists for them, and nothing says whether it is open.
      if (
        !base ||
        !(await reaches(base.organization_id)) ||
        !(await deps.quoteVisibility.sees({
          organizationId: base.organization_id,
          createdByAdminUserId: base.created_by_admin_user_id,
          assignedAdminUserId: base.assigned_admin_user_id,
        }))
      ) {
        throw notFound();
      }
      if (!OPEN.has(base.status) || base.organization_id !== quote.organizationId) throw unavailable();
      if (input.expectedVersion !== null && quote.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
      }
      await lockUnchangedRow(em, quote, { refuseSuperseded: true });
      const before = { baseQuoteOnShare: quote.baseQuoteOnShare ?? null, version: quote.version };
      quote.baseQuoteOnShare = input.onShare;
      quote.version += 1;
      await em.flush();
      return { result: quote, before, after: { baseQuoteOnShare: quote.baseQuoteOnShare, version: quote.version } };
    },
  };
}

/** A's Organization and status, read past the caller's tenant filter: the reach is judged above. */
interface BaseRow {
  readonly organization_id: string;
  readonly status: string;
  readonly created_by_admin_user_id: string | null;
  readonly assigned_admin_user_id: string | null;
}

async function readBase(em: EntityManager, id: string): Promise<BaseRow | undefined> {
  const [row] = await em.execute<BaseRow[]>(
    `select "organization_id", "status", "created_by_admin_user_id", "assigned_admin_user_id" from "quote_requests" where "id" = ?`,
    [id],
  );
  return row;
}
