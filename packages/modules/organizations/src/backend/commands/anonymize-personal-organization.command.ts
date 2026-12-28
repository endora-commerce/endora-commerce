import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Organization } from '../entities/organization.entity.js';
import { deleteOrganizationValueChanges } from '../services/organization-value-store.js';
import {
  ANONYMIZED_ADDRESS_FIELD,
  ANONYMIZED_ORGANIZATION_NAME,
  isFullyScrubbed,
} from '../services/personal-organization-service.js';

/**
 * The scrub's action. It is the audit action the hand-written entry recorded
 * before the scrub moved onto the bus, kept so the audit log is unchanged
 * (issue #2039; `specs/193-admin-form-extensions/` T134), as
 * `customer_account.anonymized` kept its own (`specs/186-aggregate-ports/`
 * T050, #1822).
 */
export const ORGANIZATION_ANONYMIZED_ACTION = 'organization.anonymized';

/**
 * `organization.anonymized` — the retention sweep's scrub of a member-less
 * personal organisation (issue #2039; `specs/193-admin-form-extensions/`
 * T134). It was a hand-audited transaction marked `command-coverage-ignore`
 * inside `PersonalOrganizationService.anonymizeIfOrphaned`; it is a Command
 * now, with the same action, the same writes and the same names-only state.
 * Under the sweep's system scope the entry has no actor, as it had.
 *
 * **An erasure** (constitution 4.7.0 XV, D-300.54): `organizations` declares
 * it in its field-set registration, so no deployment's narrowed validation,
 * `requiredWhen` or `writePermission` on the organization field set refuses
 * it. It is never registered as a writer. It carries `erasure`, the grant this
 * module received from `ctx.erasureGrant('organization.anonymized')`: the bus
 * runs it only with that grant, and only then past a deployment's catch-all
 * `admit` (`specs/189-command-middleware/` D-296.11, D-296.12).
 *
 * - The service decides whether the cascade applies (a personal organisation
 *   with no live member); this Command writes it.
 * - It writes whatever part of the scrub is still missing (issue #800), and a
 *   row the scrub already finished records nothing (`skipAudit`), so a re-run
 *   writes no second entry.
 * - What it clears: the name, the legal name, the order-confirmation
 *   recipients, every custom field value (#802), the block and rejection
 *   reasons (#843) and the registered address's lines, keeping the country.
 *   Every row of the value store (#1031) goes with them. A row found already
 *   scrubbed returns before any of this, so nothing is deleted there.
 *   `deletedAt` is stamped unless an operator's soft delete already set it.
 * - The entry records what was erased without repeating it: whether a legal
 *   name and each reason existed, how many recipients there were and which
 *   custom field keys held a value (owner ruling Q2 on #802).
 */
export function makeAnonymizePersonalOrganizationCommand(input: {
  readonly organizationId: string;
  /** The module's erasure grant for this action; without it the composed bus refuses the scrub. */
  readonly erasure?: ErasureGrant | undefined;
}): Command<Organization> {
  return {
    action: ORGANIZATION_ANONYMIZED_ACTION,
    objectType: 'organization',
    objectId: input.organizationId,
    ...(input.erasure === undefined ? {} : { erasure: input.erasure }),
    run: async ({ em }) => {
      const row = await em.findOne(Organization, { id: input.organizationId });
      if (!row) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Organization ${input.organizationId} not found.`);
      }
      // The service's pre-check ran outside this transaction; this is the re-check.
      if (isFullyScrubbed(row)) return { result: row, skipAudit: true };
      const now = new Date();
      // Non-personal facts only: the row outlives the data it describes.
      const before = {
        wasDeleted: row.deletedAt != null,
        hadLegalName: Boolean(row.legalName),
        orderConfirmationEmailCount: (row.orderConfirmationEmails ?? []).length,
        customFieldKeys: Object.keys(row.customFieldValues ?? {}).sort(),
        hadBlockedReason: row.blockedReason != null,
        hadRejectedReason: row.rejectedReason != null,
      };
      row.name = ANONYMIZED_ORGANIZATION_NAME;
      row.legalName = null;
      row.orderConfirmationEmails = [];
      row.customFieldValues = {};
      // Issue #843 — the reasons go, the block or rejection stays: its status,
      // dates and actor are not this person's data, and other flows read them.
      // `null`, not a marker: it already means "no reason given" to every
      // reader, and a marker would surface untranslated.
      row.blockedReason = null;
      row.rejectedReason = null;
      row.registeredAddress = {
        street: ANONYMIZED_ADDRESS_FIELD,
        city: ANONYMIZED_ADDRESS_FIELD,
        postalCode: ANONYMIZED_ADDRESS_FIELD,
        country: row.registeredAddress.country,
      };
      row.deletedAt ??= now;
      await em.flush();
      // Issue #1031 — and the past values its history kept, once the flush holds
      // the row's lock: an edit still under way has committed its row by then.
      await deleteOrganizationValueChanges(em, row.id);
      return {
        result: row,
        before,
        after: { anonymizedAt: now.toISOString(), isPersonal: true },
      };
    },
  };
}
