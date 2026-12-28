import type { EntityManager } from '@mikro-orm/postgresql';
import { Organization, type VatValidationOutcome } from '../entities/organization.entity.js';
import type { Command } from '@endora-commerce/platform/commands';
import {
  makeRecordTaxIdValidationCommand,
  type RecordTaxIdValidationResult,
} from '../commands/organization-tax-id-validation.command.js';
import {
  OrganizationTaxIdValidation,
  type ReturnedAddress,
} from '../entities/organization-tax-id-validation.entity.js';
import type { RegistryPlSources } from '../registry-lookup/company-registry-port.js';
import type { VatValidator, VatValidationResult } from './vat-validator-port.js';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { OrganizationEventBus } from './registration-service.js';

/**
 * Owns the tax-ID validation flow (feature 026 US7).
 *
 * Inputs:
 *  - `providerHint`: `'auto' | 'vies' | 'mf_pl' | 'format_only'`
 *      `auto` → routes Polish NIPs (PL-prefixed or 10-digit) to MF;
 *      anything that parses as a EU country code prefix → VIES; otherwise
 *      degrades to `format_only`.
 *  - `applyAutoFill`: when the result is `validated` AND the provider
 *    returned a legalName / address, the Organization's `legalName` is
 *    updated and `version` bumps. The address payload is only used for
 *    display in the panel today (no Address-entity writes here — the
 *    existing addresses module owns those).
 *
 * Output:
 *  - Always persists one `OrganizationTaxIdValidation` row, regardless of
 *    outcome, as the `organization.tax_id_validation` Command (issue #2470):
 *    the row, the Organization's summary and its one audit entry commit
 *    together. Provider outages produce `deferred` rows, which
 *    `TaxIdRetryService` repeats (issue #1878) and the admin can retry. The Organization itself NEVER fails its save because of
 *    a validation outage.
 */
export interface TriggerValidationInput {
  providerHint?: 'auto' | 'vies' | 'mf_pl' | 'format_only';
  applyAutoFill?: boolean;
  actorAdminUserId?: string | null;
}

export interface TriggerValidationResult {
  record: OrganizationTaxIdValidation;
  /** Reflects the org's post-update state when `applyAutoFill` was true. */
  organization: {
    id: string;
    legalName: string | null;
    version: number;
  } | null;
}

export interface OrganizationTaxIdValidationServiceDeps {
  emFactory: () => EntityManager;
  /** VIES adapter — production wires `new ViesClient()`; tests inject a stub. */
  vies?: VatValidator;
  /** Ministerstwo Finansów adapter — production wires `new MinisterstwoFinansowClient()`. */
  mfPl?: VatValidator;
  /** Runs the validation's write, `organization.tax_id_validation` (constitution XIII). */
  commandBus: { run<T>(command: Command<T>): Promise<T> };
  /**
   * `specs/188-policy-points/` FR-036 — where
   * `organization.tax_id_validation.resolved.v1` goes when a pending
   * Organization's `deferred` lookup resolves, so the moderation policy is
   * evaluated again. Absent, nothing is emitted.
   */
  events?: Pick<OrganizationEventBus, 'emit'>;
  /** The setting for Polish sources: under `gus` an unanswered White List lookup is not repeated (issue #1878). */
  readPlSources?: () => Promise<RegistryPlSources>;
}

export class OrganizationTaxIdValidationService {
  constructor(private readonly deps: OrganizationTaxIdValidationServiceDeps) {}

  async listForOrganization(
    organizationId: string,
    options: { limit?: number } = {},
  ): Promise<OrganizationTaxIdValidation[]> {
    if (!isUuidShape(organizationId)) return [];
    const em = this.deps.emFactory();
    return em.find(
      OrganizationTaxIdValidation,
      { organizationId },
      { orderBy: { createdAt: 'desc' }, limit: Math.min(options.limit ?? 25, 100) },
    );
  }

  async trigger(
    organizationId: string,
    input: TriggerValidationInput = {},
  ): Promise<TriggerValidationResult> {
    const em = this.deps.emFactory();
    const org = await em.findOneOrFail(Organization, {
      id: organizationId,
      deletedAt: null,
    });

    // `specs/177-tax-id-scope/` FR-006 — a personal organization has no tax ID,
    // so there is nothing to validate: refused before any provider is called
    // and before any history row is written.
    const taxId = org.taxId;
    if (taxId == null) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'This organization has no tax ID.');
    }

    // The provider is asked before the write's transaction opens; the Command
    // reads the outcome before this attempt (`specs/188-policy-points/` R-16)
    // on its own transaction, before it overwrites it.
    const providerKind = this.pickProvider(taxId, input.providerHint ?? 'auto');
    const result: VatValidationResult = await this.runProvider(providerKind, taxId);

    const written = await this.deps.commandBus.run(
      makeRecordTaxIdValidationCommand({
        organizationId,
        provider: providerKind,
        taxId,
        result,
        applyAutoFill: input.applyAutoFill === true,
        actorAdminUserId: input.actorAdminUserId ?? null,
        plSources: (await this.deps.readPlSources?.()) ?? null,
      }),
    );
    emitTaxIdValidationResolved(this.deps.events, organizationId, written, result.outcome);

    // Only an automatic attempt's answer can go unstored.
    return { record: written.record!, organization: written.organization };
  }

  private pickProvider(
    taxId: string,
    hint: 'auto' | 'vies' | 'mf_pl' | 'format_only',
  ): 'vies' | 'mf_pl' | 'format_only' {
    if (hint === 'vies') return 'vies';
    if (hint === 'mf_pl') return 'mf_pl';
    if (hint === 'format_only') return 'format_only';
    // auto-pick
    const cleaned = taxId.replace(/[\s-]+/g, '').toUpperCase();
    if (/^PL[0-9]{10}$/.test(cleaned) || /^[0-9]{10}$/.test(cleaned)) {
      return 'mf_pl';
    }
    if (/^[A-Z]{2}.+$/.test(cleaned)) {
      return 'vies';
    }
    return 'format_only';
  }

  private async runProvider(
    provider: 'vies' | 'mf_pl' | 'format_only',
    taxId: string,
  ): Promise<VatValidationResult> {
    if (provider === 'format_only') {
      const cleaned = taxId.replace(/[\s-]+/g, '');
      const looksLikeId = /^[A-Z0-9]{6,32}$/i.test(cleaned);
      return {
        outcome: looksLikeId ? 'unverified' : 'failed',
        legalName: null,
        address: null,
        errorKind: looksLikeId ? null : 'invalid_format',
      };
    }
    if (provider === 'vies') {
      if (!this.deps.vies) {
        return {
          outcome: 'deferred',
          legalName: null,
          address: null,
          errorKind: 'provider_not_wired',
        };
      }
      return this.deps.vies.validate({ taxId });
    }
    if (!this.deps.mfPl) {
      return {
        outcome: 'deferred',
        legalName: null,
        address: null,
        errorKind: 'provider_not_wired',
      };
    }
    return this.deps.mfPl.validate({ taxId });
  }
}

/**
 * `specs/188-policy-points/` FR-036, research R-16 — a deferred lookup of a
 * pending Organization resolved: the moderation policy is evaluated again by
 * this module's subscriber. After the commit, so it never announces an outcome
 * that was not stored; ids and codes only.
 */
export function emitTaxIdValidationResolved(
  events: Pick<OrganizationEventBus, 'emit'> | undefined,
  organizationId: string,
  written: Pick<RecordTaxIdValidationResult, 'previousOutcome' | 'status'>,
  outcome: VatValidationOutcome,
): void {
  if (written.previousOutcome !== 'deferred' || outcome === 'deferred' || written.status !== 'pending_verification') return;
  events?.emit('organization.tax_id_validation.resolved.v1', {
    eventId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    organizationId,
    outcome,
  });
}

// Re-export for downstream consumers that want the ReturnedAddress type.
export type { ReturnedAddress };
