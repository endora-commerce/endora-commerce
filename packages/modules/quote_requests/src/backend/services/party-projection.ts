import {
  organizationCompanyTaxId,
  type CustomerAccountRecord,
  type OrganizationRecord,
  type QuoteRequestContactStatus,
  type QuoteRequestParties,
} from '@endora-commerce/contracts';
import { recipientEligibility, type RecipientAccount } from './recipient-eligibility.js';

/**
 * How a quote's stored parties read on a detail reply — `specs/199-quote-request-parties/` T032
 * (FR-010, FR-015, US1-28; contracts/admin-api.md §6). Pure, so the shapes have one home and a
 * serialisation test; the detail DTO (T034) assembles `parties` from these.
 */

/**
 * The stored contact's state now (FR-010), from the one rule (`recipientEligibility`): `left` when
 * the account is no longer an account of the branch or of the root, `inactive` when deleted or
 * anonymised, `blocked` when blocked from signing in, else `active` — a head-office account
 * without roll-up too: its account is sound, and only sharing asks for roll-up (FR-004b).
 */
export function contactStatus(account: RecipientAccount, quoteOrganizationId: string, rootId: string): QuoteRequestContactStatus {
  switch (recipientEligibility(account, quoteOrganizationId, rootId)) {
    case 'not_member':
      return 'left';
    case 'inactive':
      return 'inactive';
    case 'blocked':
      return 'blocked';
    case 'eligible':
    case 'no_rollup':
      return 'active';
  }
}

/** The quote's contact as a detail reply names it: still shown, marked, whatever became of the account. */
export function contactParty(
  account: Pick<
    CustomerAccountRecord,
    'id' | 'firstName' | 'lastName' | 'email' | 'organizationId' | 'deletedAt' | 'anonymizedAt' | 'blockedAt' | 'subtreeRollupEnabled'
  >,
  quoteOrganizationId: string,
  rootId: string,
): QuoteRequestParties['contact'] {
  const name = `${account.firstName ?? ''} ${account.lastName ?? ''}`.trim();
  return {
    customerAccountId: account.id,
    name: name === '' ? null : name,
    email: account.email,
    organizationId: account.organizationId,
    role:
      account.organizationId === quoteOrganizationId ? 'branch' : account.organizationId === rootId ? 'head_office' : null,
    status: contactStatus(account, quoteOrganizationId, rootId),
  };
}

/**
 * A stored branch or payer Organization as a detail reply names it (FR-015): read live, and one
 * deleted after it was stored stays named, with `deleted: true`. `taxId` is `null` for a personal
 * Organization.
 */
export function organizationParty(
  organization: Pick<OrganizationRecord, 'id' | 'name' | 'legalName' | 'taxId' | 'isPersonal' | 'deletedAt'>,
): { organizationId: string; name: string; taxId: string | null; deleted: boolean } {
  return {
    organizationId: organization.id,
    name: organization.legalName || organization.name,
    taxId: organizationCompanyTaxId(organization),
    deleted: organization.deletedAt != null,
  };
}
