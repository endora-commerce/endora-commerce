/**
 * What an Organization's history calls things (issue #1031): the audited
 * actions and the fields that have words of their own in this module's bundle.
 * Anything outside these sets reads as *Other change* or draws no row — a
 * code never reaches the screen.
 */

/** This module's own actions recorded against an Organization: `auditLog.<action>`, the audit log's own keys. */
const OWN_ACTIONS = [
  'organization.admin_patch',
  'organization.allow_list_patch',
  'organization.allow_lists_replace',
  'organization.anonymized',
  'organization.approved',
  'organization.blocked',
  'organization.convert_to_company',
  'organization.create',
  'organization.delete',
  'organization.email_verified',
  'organization.invite_accept',
  'organization.merge.cancel',
  'organization.merge.finalize',
  'organization.merge.resume',
  'organization.merge.start',
  'organization.merge.structure',
  'organization.moderation.record_evaluation',
  'organization.move',
  'organization.personal.provision',
  'organization.register',
  'organization.rejected',
  'organization.sales_channels.set',
  'organization.sales_rep_assign',
  'organization.sales_rep_unassign',
  'organization.set_credit_mode',
  'organization.set_custom_field_values',
  'organization.set_parent',
  'organization.tax_id.change',
  'organization.tax_id_validation',
  'organization.unblocked',
  'organization.update',
  'organization_invitation.create',
  'organization_invitation.revoke',
  'organization_role.create',
  'organization_role.delete',
  'organization_role.update',
] as const;

/** Other modules' actions recorded against an Organization, worded here: their own bundle may be off. */
const FOREIGN_ACTIONS: Readonly<Record<string, string>> = {
  'audit.redacted': 'history.action.redacted',
  'cart.approval_limit_set': 'history.action.cartApprovalLimit',
  'catalog.product.merge_reassign': 'history.action.mergeReassign',
  'crm.opportunity.merge_reassign': 'history.action.mergeReassign',
  'order.merge_reassign': 'history.action.mergeReassign',
  'projects.project.merge_reassign_organization': 'history.action.mergeReassign',
  'quote_request.merge_reassign': 'history.action.mergeReassign',
  'customer_account.change_role': 'history.action.memberRole',
  'customer_account.promote_organization_admin': 'history.action.memberPromoted',
  'customer_account.remove_member': 'history.action.memberRemoved',
  'mfa.org_enforced': 'history.action.mfaPolicy',
  'quote_request_policy.customer_account.set': 'history.action.negotiationPolicy',
  'quote_request_policy.organization.set': 'history.action.negotiationPolicy',
};

const ACTION_KEYS: ReadonlyMap<string, string> = new Map([
  ...OWN_ACTIONS.map((action): [string, string] => [action, `auditLog.${action}`]),
  ...Object.entries(FOREIGN_ACTIONS),
]);

const OTHER_ACTION_KEY = 'history.action.other';

/** The translation key of an audited action's heading. */
export function historyActionKey(action: string): string {
  return ACTION_KEYS.get(action) ?? OTHER_ACTION_KEY;
}

const HISTORY_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'legalName',
  'taxId',
  'vatStatus',
  'registeredAddress',
  'customerGroupId',
  'orderConfirmationEmails',
  'fulfilmentStrategy',
  'fulfilmentStrategyWarehouseOrder',
  'creditInheritanceMode',
  'status',
  'isPersonal',
  'changedFields',
  'changedCustomFields',
  // The two fields of `cart.approval_limit_set`.
  'amount',
  'currency',
]);

/** The translation key of a field's label, or `null` for one the history does not show. */
export function historyFieldKey(field: string): string | null {
  return HISTORY_FIELDS.has(field) ? `history.field.${field}` : null;
}

/** Every key the history can ask the module's bundle for; the bundle test holds EN and PL to it. */
export function historyLabelKeys(): string[] {
  return [...new Set([...ACTION_KEYS.values(), OTHER_ACTION_KEY, ...[...HISTORY_FIELDS].map((field) => `history.field.${field}`)])];
}
