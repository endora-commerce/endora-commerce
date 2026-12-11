import type { MfaSubjectRef } from '@endora-commerce/contracts';
import type { MfaSocialIdentity } from '../entities/mfa-social-identity.entity.js';

/**
 * What an `mfa.social_link` / `mfa.social_unlink` audit entry may say (issue #470,
 * D-288; `specs/conventions/audit-state.md` §5).
 *
 * The link row is `@GlobalEntity`, but a customer's link is about a customer
 * account, a tenant-scoped record, and the platform audit log is one global table
 * read under `audit_log:read` without Organization reach. So a customer's entry
 * carries the provider (a code), the link row's id, when it was linked and the
 * sorted names of the fields the Command wrote — never the e-mail address the
 * provider reported, nor the provider-side subject, which is not the id of any
 * platform record.
 *
 * An admin's link is about an `AdminUser`, a platform-global record, which §5
 * leaves outside the rule: its entry keeps the e-mail address as well.
 *
 * No screen reads these values back out of the audit log — the account holder's
 * own list reads the link rows — so there is no value store.
 */

/**
 * Every top-level key a customer's social-link audit state may hold. Anything else
 * is a value until somebody classifies it on purpose —
 * `social-link-audit-sentinels.test.ts` holds every recorded state to this list.
 */
export const MFA_SOCIAL_LINK_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // The link row, by id.
  'id',
  // Which provider, as a code: `google` or `microsoft`.
  'provider',
  // When it was linked.
  'linkedAt',
  // What the Command wrote, by name.
  'changedFields',
]);

/** The admin arm's allowlist: the customer's, plus the e-mail address (§5). */
export const MFA_ADMIN_SOCIAL_LINK_AUDIT_KEYS: ReadonlySet<string> = new Set([...MFA_SOCIAL_LINK_AUDIT_KEYS, 'email']);

/** The fields a link writes and an unlink removes, sorted. */
const WRITTEN_FIELDS = ['email', 'provider', 'providerSubject'] as const;

/** A link row's audit state, for the subject it belongs to. */
export function socialLinkAuditState(
  subject: MfaSubjectRef,
  row: Pick<MfaSocialIdentity, 'id' | 'provider' | 'email' | 'linkedAt'>,
): Record<string, unknown> {
  return {
    id: row.id,
    provider: row.provider,
    ...(subject.subjectType === 'admin' ? { email: row.email } : {}),
    linkedAt: row.linkedAt.toISOString(),
    changedFields: [...WRITTEN_FIELDS],
  };
}
