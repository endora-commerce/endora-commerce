import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type {
  CustomerPasswordStatePort,
  MfaSocialLinkSummary,
  MfaSocialProvider,
  MfaSubjectRef,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { MfaSocialIdentity } from '../entities/mfa-social-identity.entity.js';
import { socialLinkAuditState } from './social-link-audit-state.js';

/**
 * The account-holder's view of their federated identities, and the one write
 * that removes one (issue #194).
 *
 * Separate from {@link SocialIdentityService}, which resolves an incoming
 * provider identity to an account at sign-in and therefore needs the account
 * resolvers and a configured provider. This surface needs neither: the links a
 * subject already holds stay visible and severable after an operator switches a
 * provider off, which is exactly when somebody wants to look at them.
 *
 * ## Why an unlink can be refused
 *
 * A customer auto-created by a federated sign-in is given a random password at
 * signup (`customer_accounts/backend.ts`) — one nobody was ever told. So
 * `password_hash is not null` is true for such an account and answers a
 * different question from the one that matters here, which is whether the
 * holder has a credential they can actually use.
 *
 * Issue #194 could not ask that question and therefore refused the **last**
 * link of every account, absolutely. Issue #222 added the datum —
 * `customer_accounts.password_set_at`, read here over
 * {@link CustomerPasswordStatePort} — so the rule is now the narrower and
 * truthful one: refuse the last link **only** while the account has no password
 * on record. Where another link remains, or a password has been set, the
 * removal goes through. An active TOTP enrolment still does not unblock it: a
 * second factor is not a first one, and nobody signs in with TOTP alone.
 *
 * That is also what makes the sentence at the seam an instruction again. It
 * told the holder to set a password first, then said plainly that there was no
 * way out (!723), because with the rule counting links the instruction named a
 * step that lifted nothing. It lifts it now, so the wording went back — in the
 * thrown message and in `errors.MFA_SOCIAL_LAST_CREDENTIAL`, both languages.
 *
 * **The admin arm asks nobody.** An `AdminUser` cannot exist without a password
 * somebody supplied: `AdminUserService.create` takes a required one (as does
 * `createAdminUserRequestSchema`), and `SocialIdentityService.signInAdmin`
 * matches an existing admin and refuses when there is none — there is no
 * auto-create on that side to mint a random hash. So the answer is structurally
 * `true` and a second column would record a constant.
 * `test/unit/mfa/admin-password-is-structural.test.ts` is what keeps that
 * premise from rotting quietly.
 */
export class SocialLinkService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: CommandBus,
    private readonly passwordState: CustomerPasswordStatePort,
  ) {}

  /** The links this subject holds, in link order, each with its unlink verdict. */
  async list(subject: MfaSubjectRef): Promise<MfaSocialLinkSummary[]> {
    const rows = await this.emFactory().find(
      MfaSocialIdentity,
      { subjectType: subject.subjectType, subjectId: subject.subjectId },
      { orderBy: { linkedAt: 'asc' } },
    );
    // Only the single-link case can be blocked, so only it asks — a status call
    // for an account with two links, or none, has nothing to look up.
    const blocked = rows.length === 1 && !(await this.#hasPasswordOnRecord(subject));
    return rows.map((row) => ({
      provider: row.provider as MfaSocialProvider,
      email: row.email,
      linkedAt: row.linkedAt.toISOString(),
      canUnlink: !blocked,
      unlinkBlockedReason: blocked ? ('last_credential' as const) : null,
    }));
  }

  /**
   * The subject an identity (`provider`, `sub`) is linked to, or `null` for an
   * identity nobody linked. One row per identity across both surfaces.
   */
  async holderOf(provider: MfaSocialProvider, providerSubject: string): Promise<MfaSubjectRef | null> {
    const row = await this.emFactory().findOne(MfaSocialIdentity, { provider, providerSubject });
    if (!row) return null;
    return { subjectType: row.subjectType as MfaSubjectRef['subjectType'], subjectId: row.subjectId };
  }

  /**
   * Link a provider identity to this subject, at its holder's request: the
   * customer OAuth exchange of a link hand-off, after the holder confirmed
   * their presence for the link ticket and completed the provider's sign-in.
   *
   * Runs through the Command Bus (Constitution XIII), so the history entry
   * names the account holder who linked it; its state is
   * {@link socialLinkAuditState}'s, which names no e-mail address for a
   * customer. Refused with `409 MFA_SOCIAL_PROVIDER_ALREADY_LINKED` when the
   * subject already holds an
   * identity of this provider; an identity another account holds is refused by
   * the caller before it gets here, and the unique index stays the last word.
   */
  async link(
    subject: MfaSubjectRef,
    identity: { provider: MfaSocialProvider; providerSubject: string; email: string },
  ): Promise<void> {
    await this.commandBus.run<void>({
      action: 'mfa.social_link',
      objectType: subject.subjectType === 'admin' ? 'admin_user' : 'customer_account',
      objectId: subject.subjectId,
      run: async ({ em }) => {
        const held = await em.findOne(MfaSocialIdentity, {
          subjectType: subject.subjectType,
          subjectId: subject.subjectId,
          provider: identity.provider,
        });
        if (held) throw providerAlreadyLinked(identity.provider);
        const row = em.create(MfaSocialIdentity, {
          subjectType: subject.subjectType,
          subjectId: subject.subjectId,
          provider: identity.provider,
          providerSubject: identity.providerSubject,
          email: identity.email,
        });
        em.persist(row);
        return {
          result: undefined,
          before: null,
          after: socialLinkAuditState(subject, row),
        };
      },
    });
  }

  /**
   * Remove one provider link from this subject.
   *
   * Runs through the Command Bus (Constitution XIII): a security-relevant
   * account change is audited co-transactionally, so a rollback takes the audit
   * row with it.
   */
  async unlink(subject: MfaSubjectRef, provider: MfaSocialProvider): Promise<void> {
    await this.commandBus.run(this.#unlinkCommand(subject, provider));
  }

  #unlinkCommand(subject: MfaSubjectRef, provider: MfaSocialProvider): Command<void> {
    return {
      action: 'mfa.social_unlink',
      objectType: subject.subjectType === 'admin' ? 'admin_user' : 'customer_account',
      objectId: subject.subjectId,
      run: async ({ em }) => {
        const where = { subjectType: subject.subjectType, subjectId: subject.subjectId };
        const rows = await em.find(MfaSocialIdentity, where);
        const target = rows.find((row) => row.provider === provider);
        if (!target) {
          throw new HttpError(
            404,
            ERROR_CODES.NOT_FOUND,
            `No ${provider} identity is linked to this account.`,
          );
        }
        if (rows.length <= 1 && !(await this.#hasPasswordOnRecord(subject))) {
          throw new HttpError(
            409,
            ERROR_CODES.MFA_SOCIAL_LAST_CREDENTIAL,
            'This is the last sign-in identity linked to the account and it has no password on record: set a password for the account first, then it can be removed.',
          );
        }
        const before = socialLinkAuditState(subject, target);
        em.remove(target);
        return { result: undefined, before, after: null };
      },
    };
  }

  /**
   * Refuse a link for a provider the subject already holds an identity of,
   * before the holder is sent to the provider at all.
   */
  async assertProviderFree(subject: MfaSubjectRef, provider: MfaSocialProvider): Promise<void> {
    const held = await this.emFactory().findOne(MfaSocialIdentity, {
      subjectType: subject.subjectType,
      subjectId: subject.subjectId,
      provider,
    });
    if (held) throw providerAlreadyLinked(provider);
  }

  /**
   * Whether the subject has a password its holder can use.
   *
   * Deliberately not wrapped in a `catch`. `customer_accounts` declares itself
   * non-deactivatable, so the gate on its port cannot be reached today — but a
   * `catch` here would be the fail-open shape whatever the manifest says, and
   * the wrong answer to this question removes somebody's last way into their
   * account. A `ModuleDisabledError` must surface as 503, not as "no password
   * on record" and not as "has one".
   */
  async #hasPasswordOnRecord(subject: MfaSubjectRef): Promise<boolean> {
    // Structurally true — see the class doc block.
    if (subject.subjectType === 'admin') return true;
    return (await this.passwordState.passwordSetAt(subject.subjectId)) !== null;
  }
}

function providerAlreadyLinked(provider: MfaSocialProvider): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.MFA_SOCIAL_PROVIDER_ALREADY_LINKED,
    `A ${provider} identity is already linked to this account. Remove it first to link a different one.`,
  );
}
