import {
  ADMIN_PERMISSION_WILDCARD,
  type AdminUserReadPort,
  type CustomerAccountValueChangeReadPort,
  type CustomerGroupReadPort,
  type PermissionReadPort,
  type RecordHistoryPage,
  type RecordHistoryQuery,
} from '@endora-commerce/contracts';
import {
  readRecordHistory,
  recordedNamesOnly,
  withoutCustomFields,
  type AuditPort,
  type RecordValueChange,
} from '@endora-commerce/platform/kernel';

/** The permission `custom_fields` gates its definitions and values with. */
const CUSTOM_FIELDS_READ_PERMISSION = 'custom_fields:read';

/**
 * What the history serves of a `customer_account` entry itself (issue #3627). Everything else an
 * entry holds stays behind `audit_log:read`: ids of roles and merges, the free text of an
 * impersonation's reason, what other modules recorded, and the values of entries from before #470.
 * A move names no Organization, since the reader may not reach the other one.
 */
export const recordedCustomerNames = recordedNamesOnly({
  servedKeys: new Set([
    'changedFields',
    'changedCustomFields',
    'blockSource',
    'hasBlockReason',
    'customerGroupId',
    'subtreeRollupEnabled',
  ]),
  namedFields: ['email', 'firstName', 'lastName', 'emailVerifiedAt', 'organizationId', 'organizationRoleId'],
});

/**
 * Whether an administrator may read custom fields. A function rather than a literal at the
 * composition site: `check:port-catches` follows the port through the value.
 */
export function createCustomFieldsReadCheck(
  permissions: Pick<PermissionReadPort, 'listPermissions'>,
): (adminUserId: string) => Promise<boolean> {
  return async (adminUserId) => {
    const held = await permissions.listPermissions(adminUserId);
    return held.includes(ADMIN_PERMISSION_WILDCARD) || held.includes(CUSTOM_FIELDS_READ_PERMISSION);
  };
}

export interface CustomerHistoryDeps {
  readonly auditLog: Pick<AuditPort, 'query'>;
  readonly adminUsers: Pick<AdminUserReadPort, 'findByIds'>;
  readonly valueChanges: CustomerAccountValueChangeReadPort;
  readonly customerGroups: Pick<CustomerGroupReadPort, 'findByIds'>;
  readonly mayReadCustomFields: () => Promise<boolean>;
}

type State = Readonly<Record<string, unknown>>;

function asState(value: unknown): State | null {
  return value === null || typeof value !== 'object' || Array.isArray(value) ? null : (value as State);
}

function groupIdOf(state: unknown): string | null {
  const id = asState(state)?.['customerGroupId'];
  return typeof id === 'string' ? id : null;
}

/** `state` with the group's name in the place of its id; a group that is gone has `name: null`. */
function withGroupName(state: unknown, names: ReadonlyMap<string, string>): unknown {
  const record = asState(state);
  if (record === null || !('customerGroupId' in record)) return state;
  const { customerGroupId: _id, ...rest } = record;
  const id = groupIdOf(state);
  return { ...rest, customerGroup: id === null ? null : { name: names.get(id) ?? null } };
}

/**
 * One page of a customer's history, newest first (issue #3627): every Command recorded against
 * `customer_account` and its id, with the values `customer_accounts` kept for it.
 *
 * **For a route that has proved the account is in the reader's reach.** `limitedReach` says that
 * the reader does not reach every Organization: the values from before the account's last move are
 * then left out, and those entries name the fields only.
 */
export async function readCustomerHistory(
  deps: CustomerHistoryDeps,
  customerAccountId: string,
  query: RecordHistoryQuery,
  reader: { readonly limitedReach: boolean },
): Promise<RecordHistoryPage> {
  return readRecordHistory(deps, {
    objectType: 'customer_account',
    objectId: customerAccountId,
    query,
    recorded: recordedCustomerNames,
    valueChanges: async (ids) => {
      const rows = await deps.valueChanges.findForAccount(customerAccountId, ids, {
        sinceLastMoveOnly: reader.limitedReach,
      });
      return new Map(
        rows.map((row): [string, RecordValueChange] => [row.id, { before: { ...row.before }, after: { ...row.after } }]),
      );
    },
    serve: async (entries) => {
      const mayReadCustomFields = await deps.mayReadCustomFields();
      const groupIds = new Set(
        entries.flatMap(({ before, after }) => [groupIdOf(before), groupIdOf(after)]).filter((id) => id !== null),
      );
      const groups = groupIds.size === 0 ? [] : await deps.customerGroups.findByIds([...groupIds]);
      const names = new Map(groups.map((group) => [group.id, group.name]));
      const shown = (state: unknown): unknown =>
        withGroupName(mayReadCustomFields ? state : withoutCustomFields(state), names);
      return entries.map(({ before, after }) => ({ before: shown(before), after: shown(after) }));
    },
  });
}
