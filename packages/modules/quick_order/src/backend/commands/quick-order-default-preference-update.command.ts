import type { QuickOrderPreference, QuickOrderPreferenceUpsert } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { QuickOrderDefaultPreference } from '../entities/quick-order-default-preference.entity.js';
import { preferenceAuditState, preferenceUpdatedAuditState } from '../services/default-preference-audit-state.js';

/**
 * `quick_order.default_preference.update` (issue #2474, Constitution XIII) — a
 * buyer's or an operator's write of one scope's default ordering preferences.
 * The Command Bus records its one audit entry, with the actor it derives from
 * the request, in the write's own transaction; the service authorises the
 * write and checks the addresses before it builds this Command.
 *
 * Each field: `undefined` leaves the stored value, an explicit `null` clears it.
 * The audit state follows `default-preference-audit-state.ts`: the scope and
 * the chosen ids, never the `scopeId` (issue #470, D-288).
 */
export const QUICK_ORDER_DEFAULT_PREFERENCE_UPDATE_ACTION = 'quick_order.default_preference.update';

export const QUICK_ORDER_DEFAULT_PREFERENCE_OBJECT_TYPE = 'QuickOrderDefaultPreference';

const FIELDS = [
  'defaultPaymentMethodId',
  'defaultDeliveryMethodId',
  'defaultBillingAddressId',
  'defaultShippingAddressId',
] as const;

export function toPreferenceContract(row: QuickOrderDefaultPreference): QuickOrderPreference {
  return {
    scope: row.scope,
    scopeId: row.scopeId,
    defaultPaymentMethodId: row.defaultPaymentMethodId ?? null,
    defaultDeliveryMethodId: row.defaultDeliveryMethodId ?? null,
    defaultBillingAddressId: row.defaultBillingAddressId ?? null,
    defaultShippingAddressId: row.defaultShippingAddressId ?? null,
  };
}

/**
 * @param rowId the id of the scope's row, read before the Command runs: the stored
 *   row's, or a fresh one for a first write. The entry is recorded against it, so
 *   the Command refuses to write a row with any other id.
 */
export function makeQuickOrderDefaultPreferenceUpdateCommand(
  input: QuickOrderPreferenceUpsert,
  rowId: string,
): Command<QuickOrderPreference> {
  return {
    action: QUICK_ORDER_DEFAULT_PREFERENCE_UPDATE_ACTION,
    objectType: QUICK_ORDER_DEFAULT_PREFERENCE_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      let row = await em.findOne(QuickOrderDefaultPreference, { scope: input.scope, scopeId: input.scopeId });
      if (row !== null && row.id !== rowId) {
        // Another write created the scope's row after it was read. The unique
        // (scope, scope_id) constraint refused the same race before this Command.
        throw new Error('quick_order: the default preference row changed while it was being written; retry.');
      }
      const before = row ? toPreferenceContract(row) : null;
      if (row === null) {
        row = em.create(QuickOrderDefaultPreference, { id: rowId, scope: input.scope, scopeId: input.scopeId });
      }
      for (const field of FIELDS) {
        if (field in input && input[field] !== undefined) {
          row[field] = input[field] ?? null;
        }
      }
      em.persist(row);
      await em.flush();
      const after = toPreferenceContract(row);
      return {
        result: after,
        before: before ? preferenceAuditState(before) : null,
        after: preferenceUpdatedAuditState(before, after),
      };
    },
  };
}
