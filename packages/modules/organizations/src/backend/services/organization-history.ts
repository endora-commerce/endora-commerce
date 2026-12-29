import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ADMIN_PERMISSION_WILDCARD,
  type AdminUserReadPort,
  type PermissionReadPort,
  type RecordHistoryPage,
  type RecordHistoryQuery,
} from '@endora-commerce/contracts';
import {
  readRecordHistory,
  recordedNamesOnly,
  withoutCustomFields,
  type AuditPort,
  type RecordHistoryStates,
  type RecordValueChange,
} from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { OrganizationValueChange } from '../entities/organization-value-change.entity.js';
import { ORGANIZATION_VALUE_FIELDS } from './organization-value-store.js';

/** The permission `custom_fields` gates its definitions and values with. */
const CUSTOM_FIELDS_READ_PERMISSION = 'custom_fields:read';

/** The codes and names of an entry's own state the history serves. */
const SERVED_KEYS: ReadonlySet<string> = new Set([
  'status',
  'isPersonal',
  'creditInheritanceMode',
  'changedFields',
  'changedCustomFields',
]);

/** The fields whose values an entry may hold and the history only names. */
const NAMED_FIELDS = [
  ...ORGANIZATION_VALUE_FIELDS,
  'legalName',
  'registeredAddress',
  'customerGroupId',
  'orderConfirmationEmails',
] as const;

/**
 * What the history serves of an entry itself: that it happened, a few codes, and
 * the **names** of what changed — never a value, whatever the entry holds.
 *
 * An `organization` entry is written by many Commands, other modules' among
 * them, and holds ids, counts and codes meant for the audit log, behind
 * `audit_log:read`; a reader of the history holds only the page's own
 * permission. And an entry from before names-only recording (#470) holds the
 * whole Organization: on one that was a private person's and is now a company,
 * that is the person's name, e-mail addresses and custom fields. So both sides
 * are compared here and only the names of what differs go on; values come from
 * this module's store alone, whose rows a conversion deletes.
 */
export const recordedNames = recordedNamesOnly({ servedKeys: SERVED_KEYS, namedFields: NAMED_FIELDS });

/**
 * Whether an administrator may read custom fields. A function rather than a
 * literal at the composition site: `check:port-catches` follows the port
 * through the value.
 */
export function createCustomFieldsReadCheck(
  permissions: Pick<PermissionReadPort, 'listPermissions'>,
): (adminUserId: string) => Promise<boolean> {
  return async (adminUserId) => {
    const held = await permissions.listPermissions(adminUserId);
    return held.includes(ADMIN_PERMISSION_WILDCARD) || held.includes(CUSTOM_FIELDS_READ_PERMISSION);
  };
}

export interface OrganizationHistoryDeps {
  readonly auditLog: Pick<AuditPort, 'query'>;
  readonly adminUsers: Pick<AdminUserReadPort, 'findByIds'>;
  readonly mayReadCustomFields: () => Promise<boolean>;
}

/**
 * One page of an Organization's history, newest first (issue #1031): every
 * Command recorded against `organization` and its id, with the values this
 * module's store kept for it. An entry without a row serves
 * the names of what it changed ({@link recordedNames}).
 *
 * **For a route that has proved the Organization is in the reader's reach** —
 * the audit log is no Organization's row and nothing filters a read of it. The
 * store is read by the same id, so a pointer to another Organization's row
 * reads nothing.
 */
export async function readOrganizationHistory(
  em: EntityManager,
  deps: OrganizationHistoryDeps,
  organizationId: string,
  query: RecordHistoryQuery,
): Promise<RecordHistoryPage> {
  return readRecordHistory(deps, {
    objectType: 'organization',
    objectId: organizationId,
    query,
    recorded: recordedNames,
    valueChanges: async (ids) => {
      const rows = await withSystemScope("organizations: an Organization's history, for an operator in its reach", () =>
        em.find(OrganizationValueChange, { organizationId, id: { $in: [...ids] } }),
      );
      return new Map(
        rows.map((row): [string, RecordValueChange] => [
          row.id,
          { before: { ...row.before }, after: { ...row.after } },
        ]),
      );
    },
    serve: async (entries: readonly RecordHistoryStates[]) => {
      const mayReadCustomFields = await deps.mayReadCustomFields();
      return entries.map((entry) => ({
        before: mayReadCustomFields ? entry.before : withoutCustomFields(entry.before),
        after: mayReadCustomFields ? entry.after : withoutCustomFields(entry.after),
      }));
    },
  });
}
