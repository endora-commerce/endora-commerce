import type { MfaSubjectRef } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { MfaSocialIdentity } from '../entities/mfa-social-identity.entity.js';
import { mfaAccountObjectType } from '../services/mfa-enrolment-audit-state.js';
import type { OAuthIdentity } from '../services/oauth-provider-service.js';

/**
 * The link a federated sign-in writes, as a Command (issue #2474). The entry is
 * about the account the identity signs into:
 *
 * - `mfa.social_linked` — an administrator's sign-in, recorded on every
 *   sign-in as before (the link is created on the first one, and its e-mail
 *   address and last use are brought up to date on each);
 * - `mfa.social_account_created` — the link of a customer account the sign-in
 *   has just created through `customer_accounts`' own Command.
 *
 * The state follows `social-link-audit-state.ts`: the link's id, the provider,
 * when it was linked and the sorted names of the fields written. An
 * administrator's entry keeps the e-mail address the provider reported, as an
 * `AdminUser` is platform-global (`audit-state.md` §5); a customer's never
 * does. The provider-side subject is recorded on neither.
 */
export type SocialSignInLinkAction = 'mfa.social_linked' | 'mfa.social_account_created';

/** Every field a new link row is written with, sorted. */
const CREATED_FIELDS = ['email', 'lastUsedAt', 'provider', 'providerSubject', 'subjectId', 'subjectType'] as const;

export function makeSocialSignInLinkCommand(
  action: SocialSignInLinkAction,
  subject: MfaSubjectRef,
  identity: Pick<OAuthIdentity, 'provider' | 'sub' | 'email'>,
): Command<void> {
  return {
    action,
    objectType: mfaAccountObjectType(subject.subjectType),
    objectId: subject.subjectId,
    run: async ({ em }) => {
      const email = identity.email ?? '';
      let link = await em.findOne(MfaSocialIdentity, {
        provider: identity.provider,
        providerSubject: identity.sub,
      });
      let changedFields: string[];
      if (!link) {
        link = em.create(MfaSocialIdentity, {
          subjectType: subject.subjectType,
          subjectId: subject.subjectId,
          provider: identity.provider,
          providerSubject: identity.sub,
          email,
          lastUsedAt: new Date(),
        });
        em.persist(link);
        changedFields = [...CREATED_FIELDS];
      } else {
        changedFields = link.email === email ? ['lastUsedAt'] : ['email', 'lastUsedAt'];
        link.email = email;
        link.lastUsedAt = new Date();
      }
      await em.flush();
      return {
        result: undefined,
        before: null,
        after: {
          id: link.id,
          provider: link.provider,
          ...(subject.subjectType === 'admin' ? { email: link.email } : {}),
          linkedAt: link.linkedAt.toISOString(),
          changedFields,
        },
      };
    },
  };
}

/**
 * `mfa.social_link_refreshed` — a customer signs in through the identity they
 * linked, and the provider now reports an e-mail address other than the one
 * stored: the link takes the new address (and the time of use). The entry is
 * about the customer account and names the field only, never either address
 * (`MFA_SOCIAL_LINK_AUDIT_KEYS`). A sign-in that changes only the time of use
 * is bookkeeping and runs no Command.
 *
 * An administrator's link never takes this path: every administrator sign-in
 * runs `mfa.social_linked`, whose entry already names `email` when it changed.
 */
export function makeSocialLinkRefreshedCommand(
  subject: MfaSubjectRef,
  linkId: string,
  email: string,
): Command<void> {
  return {
    action: 'mfa.social_link_refreshed',
    objectType: mfaAccountObjectType(subject.subjectType),
    objectId: subject.subjectId,
    run: async ({ em }) => {
      const link = await em.findOne(MfaSocialIdentity, { id: linkId });
      if (!link) return { result: undefined, skipAudit: true };
      const changed = link.email !== email;
      link.email = email;
      link.lastUsedAt = new Date();
      await em.flush();
      if (!changed) return { result: undefined, skipAudit: true };
      return {
        result: undefined,
        before: null,
        after: { id: link.id, provider: link.provider, changedFields: ['email'] },
      };
    },
  };
}
