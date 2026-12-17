import type { Command } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Tax } from '../entities/tax.entity.js';

/**
 * The tax rule Commands (issue #2474, Constitution XIII). `PUT
 * /api/v1/admin/taxes/:code` runs `tax.upsert` and `DELETE
 * /api/v1/admin/taxes/:id` runs `tax.delete`; the Command Bus records each
 * write's one audit entry, with the actor it derives from the request, in the
 * write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. A `Tax` is `@GlobalEntity` and is about no
 * tenant-scoped record, so its entry may carry values
 * (`specs/conventions/audit-state.md` §5): the code and the rate.
 */
export const TAX_UPSERT_ACTION = 'tax.upsert';
export const TAX_DELETE_ACTION = 'tax.delete';
export const TAX_OBJECT_TYPE = 'tax';

export interface TaxUpsertInput {
  code: string;
  name: string;
  rate: number;
  country?: string | null;
  productType?: 'simple' | 'configurable' | 'grouped' | 'bundle' | 'virtual' | null;
  appliesToVatStatuses?: Array<'vat_payer' | 'vat_exempt' | 'reverse_charge'>;
  isDefault?: boolean;
  priority?: number;
}

/** What `tax.upsert` answers: the rule, and whether this write created it. */
export interface TaxUpsertResult {
  readonly tax: Tax;
  readonly created: boolean;
}

export interface TaxUpsertCommandDeps {
  /**
   * Refuses a country code the dictionaries do not hold. Runs inside the
   * Command, so a refusal rolls back the whole write — the cleared default
   * rule included.
   */
  validateCountry(country: string, existing: Tax | null): Promise<void>;
  /**
   * The kernel's membership writer (feature 005 / T027b). Optional so narrow
   * tests can construct the Command without sales channels; the module's
   * composition provides it.
   */
  salesChannelMembership?: Pick<SalesChannelMembershipPort, 'bindToDefaultIfEmpty'> | undefined;
}

/**
 * `tax.upsert` — creates the rule with `input.code`, or changes the stored one.
 *
 * A rule it creates is bound to the system-default sales channel inside the
 * Command's transaction (issue #2542, as `category.create` does since #1970):
 * a create whose bind fails — no system-default channel among the causes —
 * leaves neither the rule, its membership, the membership's entry nor this
 * Command's entry. A change to a stored rule binds nothing.
 *
 * @param rowId the id of the rule with this code, read before the Command runs:
 *   the stored rule's, or a fresh one for a create. The entry is recorded
 *   against it, so the Command refuses to write a rule with any other id.
 */
export function makeUpsertTaxCommand(
  deps: TaxUpsertCommandDeps,
  input: TaxUpsertInput,
  rowId: string,
): Command<TaxUpsertResult> {
  return {
    action: TAX_UPSERT_ACTION,
    objectType: TAX_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em, actor }) => {
      const existing = await em.findOne(Tax, { code: input.code });
      if (existing !== null && existing.id !== rowId) {
        // Another write created the rule after it was read. The unique `code`
        // constraint refused the same race before this Command.
        throw new Error('taxes: the tax rule changed while it was being written; retry.');
      }
      if (input.country != null) await deps.validateCountry(input.country, existing);
      if (input.isDefault) {
        // At most one rule is the default (`uniq_taxes_one_default`). On this
        // transaction, so a write that is refused leaves the previous default.
        await em.nativeUpdate(Tax, { isDefault: true, code: { $ne: input.code } }, { isDefault: false });
      }
      let row = existing;
      if (row !== null) {
        row.name = input.name;
        row.rate = String(input.rate);
        if (input.country !== undefined) row.country = input.country;
        if (input.productType !== undefined) row.productType = input.productType;
        if (input.appliesToVatStatuses !== undefined) row.appliesToVatStatuses = input.appliesToVatStatuses;
        if (input.isDefault !== undefined) row.isDefault = input.isDefault;
        if (input.priority !== undefined) row.priority = input.priority;
      } else {
        row = em.create(Tax, {
          id: rowId,
          code: input.code,
          name: input.name,
          rate: String(input.rate),
          ...(input.country !== undefined ? { country: input.country } : {}),
          ...(input.productType !== undefined ? { productType: input.productType } : {}),
          ...(input.appliesToVatStatuses !== undefined
            ? { appliesToVatStatuses: input.appliesToVatStatuses }
            : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
        });
        em.persist(row);
      }
      await em.flush();
      if (existing === null) {
        // After the row is written, on this `em`: the writer enlists in the open
        // transaction, so the bridge row and its entry commit or roll back with
        // the rule.
        await deps.salesChannelMembership?.bindToDefaultIfEmpty('tax', row.id, {
          em,
          actorAdminUserId: actor.actorAdminUserId,
        });
      }
      return {
        result: { tax: row, created: existing === null },
        before: null,
        after: { code: row.code, rate: row.rate },
      };
    },
  };
}

/**
 * `tax.delete` — removes the rule. A rule that does not exist is not an error
 * (the route answers 204 either way): nothing is written, and nothing recorded.
 */
export function makeDeleteTaxCommand(id: string): Command<void> {
  return {
    action: TAX_DELETE_ACTION,
    objectType: TAX_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await em.findOne(Tax, { id });
      if (row === null) return { result: undefined, skipAudit: true };
      const before = { code: row.code };
      em.remove(row);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}
