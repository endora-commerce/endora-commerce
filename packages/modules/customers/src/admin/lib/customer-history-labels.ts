/**
 * What a customer's history calls things (issue #3627): the audited actions and the fields that
 * have words of their own in this module's bundle. Anything outside these sets reads as *Other
 * change* or draws no row — a code never reaches the screen.
 */

/**
 * The actions recorded against a customer account, other modules' among them, worded here: their
 * own bundle may be off.
 */
const ACTION_KEYS: Readonly<Record<string, string>> = {
  'customer_account.create': 'history.action.created',
  'customer_account.register_standalone': 'history.action.registered',
  'customer_account.register_social': 'history.action.registered',
  'mfa.social_account_created': 'history.action.registered',
  'customer_account.update_profile': 'history.action.updated',
  'customer.custom_fields.update': 'history.action.updated',
  'customer_account.email_verified': 'history.action.emailVerified',
  'customer_account.blocked': 'history.action.blocked',
  'customer_account.unblocked': 'history.action.unblocked',
  'customer_account.deleted': 'history.action.deleted',
  'customer_account.restored': 'history.action.restored',
  'customer_account.anonymized': 'history.action.anonymized',
  'customer_account.group_assigned': 'history.action.group',
  'customer_account.organization.change': 'history.action.organization',
  'customer_account.organization_assigned': 'history.action.organization',
  'customer_account.organization_unassigned': 'history.action.organization',
  'customer_account.attach_organization': 'history.action.organization',
  'customer_account.set_subtree_rollup': 'history.action.branches',
  'customer_account.set_preferred_language': 'history.action.language',
  'customer_account.change_password': 'history.action.password',
  'customer_account.password_reset': 'history.action.password',
  'customer_account.password_reset_requested': 'history.action.passwordResetRequested',
  'customer_account.authentication_throttled': 'history.action.signInPaused',
  'customer_account.authentication_throttle_cleared': 'history.action.signInResumed',
  'mfa.setup': 'history.action.mfa',
  'mfa.enabled': 'history.action.mfa',
  'mfa.disabled': 'history.action.mfa',
  'mfa.recovery_codes_regenerated': 'history.action.mfa',
  'mfa.recovery_code_used': 'history.action.recoveryCodeUsed',
  'mfa.second_step_locked': 'history.action.signInPaused',
  'mfa.reset': 'history.action.mfaReset',
  'mfa.reset_bulk': 'history.action.mfaReset',
  'mfa.social_link': 'history.action.socialSignIn',
  'mfa.social_link_refreshed': 'history.action.socialSignIn',
  'mfa.social_unlink': 'history.action.socialSignIn',
  'impersonation.start': 'history.action.supportStarted',
  'impersonation.end': 'history.action.supportEnded',
  'impersonation.reasons_erase': 'history.action.redacted',
  'shopping_list.erase_for_account': 'history.action.redacted',
  'comparison.erase_for_account': 'history.action.redacted',
  'analytics_event.erase_for_account': 'history.action.redacted',
  'audit.redacted': 'history.action.redacted',
  'newsletter_subscriber.erase_for_account': 'history.action.redacted',
  'forms.entries.erase_for_account': 'history.action.redacted',
  'availability_notification.erase_for_account': 'history.action.redacted',
  'mfa.erase_for_account': 'history.action.redacted',
  'pwa.erase_for_account': 'history.action.redacted',
  'quote_request_policy.customer_account.set': 'history.action.negotiationPolicy',
};

const OTHER_ACTION_KEY = 'history.action.other';

/** The translation key of an audited action's heading. */
export function historyActionKey(action: string): string {
  return Object.hasOwn(ACTION_KEYS, action) ? ACTION_KEYS[action]! : OTHER_ACTION_KEY;
}

const HISTORY_FIELDS: ReadonlySet<string> = new Set([
  'firstName',
  'lastName',
  'email',
  'emailVerifiedAt',
  'organizationId',
  'organizationRoleId',
  'customerGroup',
  'blockSource',
  'hasBlockReason',
  'subtreeRollupEnabled',
  'changedFields',
  'changedCustomFields',
]);

/** The translation key of a field's label, or `null` for one the history does not show. */
export function historyFieldKey(field: string): string | null {
  return HISTORY_FIELDS.has(field) ? `history.field.${field}` : null;
}

/** Every key the history can ask the module's bundle for; the bundle test holds EN and PL to it. */
export function historyLabelKeys(): string[] {
  return [...new Set([...Object.values(ACTION_KEYS), OTHER_ACTION_KEY, ...[...HISTORY_FIELDS].map((field) => `history.field.${field}`)])];
}
