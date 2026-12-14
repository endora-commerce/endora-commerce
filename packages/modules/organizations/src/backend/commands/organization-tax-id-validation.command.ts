import type { Command } from '@endora-commerce/platform/commands';
import { Organization, type OrganizationStatus, type VatValidationOutcome } from '../entities/organization.entity.js';
import { OrganizationTaxIdValidation } from '../entities/organization-tax-id-validation.entity.js';
import type { VatValidationResult } from '../services/vat-validator-port.js';

export interface RecordTaxIdValidationInput {
  readonly organizationId: string;
  readonly provider: 'vies' | 'mf_pl' | 'format_only';
  /** The tax ID the provider was asked about. */
  readonly taxId: string;
  /** The provider's answer, obtained before the transaction opened. */
  readonly result: VatValidationResult;
  readonly applyAutoFill: boolean;
  readonly actorAdminUserId: string | null;
}

export interface RecordTaxIdValidationResult {
  readonly record: OrganizationTaxIdValidation;
  /** The Organization after the write, when the legal name was filled in. */
  readonly organization: { id: string; legalName: string | null; version: number } | null;
  /** The outcome before this attempt (`specs/188-policy-points/` R-16). */
  readonly previousOutcome: VatValidationOutcome | null;
  readonly status: OrganizationStatus;
}

/**
 * `organization.tax_id_validation` (feature 026 US7; issue #2470, constitution
 * XIII) — one VAT validation's write: the history row, the Organization's
 * "last validation" summary (`vatValidatedAt`, `vatValidationProvider`,
 * `vatValidationOutcome`) and, when asked and the provider returned one, the
 * legal name. One transaction, one entry.
 *
 * The provider is called before the Command runs: a registry lookup is a
 * network call, and a transaction held open across it would hold a connection
 * and the Organization's row for its duration.
 *
 * The entry is recorded against the Organization with the provider and the
 * outcome as codes and whether the legal name was filled in — never the tax ID
 * or the legal name (`specs/conventions/audit-state.md`, D-288). It is the
 * state the hand-written entry recorded before, with `appliedAutoFill` always a
 * boolean.
 */
export function makeRecordTaxIdValidationCommand(
  input: RecordTaxIdValidationInput,
): Command<RecordTaxIdValidationResult> {
  return {
    action: 'organization.tax_id_validation',
    objectType: 'organization',
    objectId: input.organizationId,
    run: async ({ em }) => {
      const org = await em.findOneOrFail(Organization, { id: input.organizationId, deletedAt: null });
      const previousOutcome = org.vatValidationOutcome ?? null;
      const { result } = input;
      const record = em.create(OrganizationTaxIdValidation, {
        organizationId: input.organizationId,
        provider: input.provider,
        outcome: result.outcome,
        taxIdValue: input.taxId,
        legalNameReturned: result.legalName,
        addressReturned: result.address,
        errorKind: result.errorKind,
        requestedByAdminUserId: input.actorAdminUserId,
      });
      em.persist(record);
      // Stamped regardless of outcome: the admin panel reads the summary off
      // the Organization.
      org.vatValidatedAt = new Date();
      org.vatValidationProvider = input.provider;
      org.vatValidationOutcome = result.outcome;
      const appliedAutoFill = input.applyAutoFill && result.outcome === 'validated' && !!result.legalName;
      if (appliedAutoFill) org.legalName = result.legalName;
      await em.flush();
      return {
        result: {
          record,
          organization: appliedAutoFill ? { id: org.id, legalName: org.legalName ?? null, version: org.version } : null,
          previousOutcome,
          status: org.status,
        },
        before: null,
        after: { provider: input.provider, outcome: result.outcome, appliedAutoFill },
      };
    },
  };
}
