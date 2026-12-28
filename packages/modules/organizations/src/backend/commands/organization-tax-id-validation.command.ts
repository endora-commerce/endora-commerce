import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { Organization, type OrganizationStatus, type VatValidationOutcome } from '../entities/organization.entity.js';
import { OrganizationTaxIdValidation } from '../entities/organization-tax-id-validation.entity.js';
import { clearTaxIdRetry, nextTaxIdRetryAt, startTaxIdRetry } from '../registry-lookup/retry-schedule.js';
import type { RegistryPlSources } from '../registry-lookup/company-registry-port.js';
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
  /**
   * Issue #1878 — set for an automatic attempt: the `taxIdRetryAt` the worker
   * put on the Organization when it took it. Anything else there by now means
   * that somebody else has decided meanwhile, and nothing is stored.
   */
  readonly retryClaim?: Date;
  /** The setting for Polish sources, which decides whether a Polish number is asked about again. */
  readonly plSources?: RegistryPlSources | null;
}

export interface RecordTaxIdValidationResult {
  /** `null` for an automatic attempt whose answer was no longer wanted. */
  readonly record: OrganizationTaxIdValidation | null;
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
 *
 * It also keeps the automatic retry (issue #1878): an unanswered lookup starts
 * it and any other outcome ends it. An automatic attempt that is unanswered
 * again moves the schedule on and leaves the rest of the Organization, its
 * `version` included, as it was — an operator's open form must not go stale
 * because a registry is still down.
 */
export function makeRecordTaxIdValidationCommand(
  input: RecordTaxIdValidationInput,
): Command<RecordTaxIdValidationResult> {
  return {
    action: 'organization.tax_id_validation',
    objectType: 'organization',
    objectId: input.organizationId,
    run: async ({ em }) => {
      const { result, retryClaim } = input;
      const org = await em.findOneOrFail(
        Organization,
        { id: input.organizationId, deletedAt: null },
        ...(retryClaim ? [{ lockMode: LockMode.PESSIMISTIC_WRITE }] : []),
      );
      const previousOutcome = org.vatValidationOutcome ?? null;
      if (retryClaim && (org.taxIdRetryAt?.getTime() !== retryClaim.getTime() || org.taxId !== input.taxId)) {
        return { result: { record: null, organization: null, previousOutcome, status: org.status }, skipAudit: true };
      }
      const now = new Date();
      const record = em.create(OrganizationTaxIdValidation, {
        organizationId: input.organizationId,
        provider: input.provider,
        outcome: result.outcome,
        taxIdValue: input.taxId,
        legalNameReturned: result.legalName,
        addressReturned: result.address,
        errorKind: result.errorKind,
        requestedByAdminUserId: input.actorAdminUserId,
        ...(retryClaim ? { origin: 'retry' as const } : {}),
      });
      em.persist(record);
      if (retryClaim && result.outcome === 'deferred') {
        await em.flush();
        const attempts = org.taxIdRetryAttempts + 1;
        await em.execute(
          `update "organizations" set "tax_id_retry_attempts" = ?, "tax_id_retry_at" = ? where "id" = ?`,
          [attempts, nextTaxIdRetryAt(attempts, org.taxIdRetrySince ?? now, now), org.id],
        );
        return {
          result: { record, organization: null, previousOutcome, status: org.status },
          before: null,
          after: { provider: input.provider, outcome: result.outcome, appliedAutoFill: false },
        };
      }
      // Stamped regardless of outcome: the admin panel reads the summary off
      // the Organization.
      org.vatValidatedAt = now;
      org.vatValidationProvider = input.provider;
      org.vatValidationOutcome = result.outcome;
      if (result.outcome === 'deferred') {
        startTaxIdRetry(org, { errorKind: result.errorKind, plSources: input.plSources ?? null }, now);
      }
      if (result.outcome !== 'deferred') clearTaxIdRetry(org);
      const legalNameBefore = org.legalName ?? null;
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
        after: {
          provider: input.provider,
          outcome: result.outcome,
          appliedAutoFill,
          // Named, so the Organization's history says it (#1031); never the value.
          ...(appliedAutoFill && legalNameBefore !== org.legalName ? { changedFields: ['legalName'] } : {}),
        },
      };
    },
  };
}
