import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { MfaSocialIdentity } from '../entities/mfa-social-identity.entity.js';
import {
  makeSocialLinkRefreshedCommand,
  makeSocialSignInLinkCommand,
} from '../commands/mfa-social-identity.commands.js';
import type { OAuthIdentity } from './oauth-provider-service.js';
import type { CustomerChannelAccess } from './customer-channel-access.js';

/**
 * Resolves a federated identity to a platform account and records the link
 * (feature 042, R6). Account find/create is delegated to injected ports so the
 * `mfa` module never reaches into the customer/admin internals (Principle I):
 *   - Storefront: the stored link decides. An identity (`provider`, `sub`)
 *     linked to a customer account signs into that account, whatever e-mail
 *     address the provider reports this time and whether or not it marks it
 *     verified. An identity nobody linked never joins an existing account: when
 *     its e-mail address belongs to one, the sign-in is refused with
 *     `link_required` and nothing is written — the account holder signs in with
 *     their password and links the provider from account settings
 *     ({@link SocialLinkService.link}). Otherwise a verified address creates a
 *     standalone customer (when registration-without-organization is allowed)
 *     for the sales channel the sign-in was started on — and only where that
 *     channel is open to anonymous visitors (feature 154, owner decision D6) —
 *     and links the identity to it. A **blocked** account is refused, as the
 *     password sign-in refuses it, before anything is written.
 *   - Admin: match an existing, active admin user only — never auto-create.
 *
 * Admin accounts are matched by the provider's verified e-mail, not by an
 * existing `(provider, sub)` link: there is no flow in which an administrator
 * links a provider identity deliberately, so requiring a prior link would leave
 * admin federated sign-in with no way to begin (spec FR-022). What keeps the
 * match from being the whole decision is what happens after it — the route
 * hands every subject to the same second-factor decision the password sign-in
 * takes.
 *
 * A successful answer carries the account's organisation (`null` for an
 * administrator, or a customer with none), because the second-factor policy an
 * organisation enforces is resolved from it.
 *
 * Issue #2474 — the link is written by a Command
 * (`commands/mfa-social-identity.commands.ts`), which records the sign-in's one
 * audit entry: `mfa.social_linked` for an administrator, on every sign-in, and
 * `mfa.social_account_created` for the link of a customer account the sign-in
 * created. A sign-in through a link a customer already holds records
 * `mfa.social_link_refreshed` when the provider reports another e-mail address,
 * and nothing when only the time of use changes.
 */
export interface SocialAccountMatch {
  id: string;
  /** The account's organisation, when the resolver knows it. */
  organizationId?: string | null;
  /** `true` for a customer account an operator has blocked. */
  blocked?: boolean;
}

export interface SocialIdentityDeps {
  resolveCustomerByEmail: (email: string) => Promise<SocialAccountMatch | null>;
  /** The customer account a stored link names, or `null` when it no longer exists. */
  resolveCustomerById: (id: string) => Promise<SocialAccountMatch | null>;
  /**
   * Returns the new account id, or null when personal (org-less) registration is
   * off on the channel (`customers.allow_registration_without_organization`):
   * the only refusal it has, which `signInCustomer` answers as
   * `registration_disabled_in_channel` (issue #789).
   * The new personal Organization gets exactly `salesChannelId` — the channel
   * the sign-in was started on (feature 154, D6).
   */
  autoCreateCustomer: (
    email: string,
    context: {
      salesChannelId: string;
      /**
       * Issue #652 (D-292) — the language the new account records, already
       * resolved against that channel. Absent, none.
       */
      preferredLanguage?: string | null;
    },
  ) => Promise<SocialAccountMatch | null>;
  resolveAdminByEmail: (email: string) => Promise<{ id: string } | null>;
}

export type SocialSignInResult =
  | { ok: true; subjectId: string; organizationId: string | null }
  | {
      ok: false;
      reason:
        | 'unverified'
        | 'registration_disabled_in_channel'
        | 'no_account'
        | 'blocked'
        | 'sales_channel_sign_in_required'
        /** Unlinked, and its e-mail address belongs to an existing account. */
        | 'link_required'
        /** Linked to an account of the other surface. */
        | 'linked_elsewhere';
    };

/** Where a customer's federated sign-in was started: the OAuth transaction's channel. */
export interface CustomerSignInContext {
  salesChannelId: string | null;
  /**
   * Issue #652 (D-292) — the language of the page the sign-in was started on,
   * resolved against that channel; what an account created here records.
   */
  preferredLanguage?: string | null;
}

export class SocialIdentityService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly deps: SocialIdentityDeps,
    private readonly commandBus: CommandBus,
    /** Feature 154 — whether the started-on channel admits a new account at all. */
    private readonly newAccountAdmission: Pick<CustomerChannelAccess, 'admitsNewAccount'>,
  ) {}

  async signInCustomer(
    identity: OAuthIdentity,
    context: CustomerSignInContext,
  ): Promise<SocialSignInResult> {
    // 1. The stored link decides. A linked identity signs into the account it
    //    is linked to; the e-mail claim of this sign-in, verified or not, plays
    //    no part (Microsoft's ID tokens commonly carry no `email_verified`).
    const em = this.emFactory();
    const link = await em.findOne(MfaSocialIdentity, {
      provider: identity.provider,
      providerSubject: identity.sub,
    });
    if (link) {
      // One row per identity across both surfaces: an identity an
      // administrator account holds is not a customer's way in.
      if (link.subjectType !== 'customer') return { ok: false, reason: 'linked_elsewhere' };
      const linked = await this.deps.resolveCustomerById(link.subjectId);
      if (!linked) return { ok: false, reason: 'no_account' };
      if (linked.blocked) return { ok: false, reason: 'blocked' };
      if (identity.email && identity.email !== link.email) {
        await this.commandBus.run(
          makeSocialLinkRefreshedCommand({ subjectType: 'customer', subjectId: linked.id }, link.id, identity.email),
        );
      } else {
        await this.#touchLink(em, link);
      }
      return { ok: true, subjectId: linked.id, organizationId: linked.organizationId ?? null };
    }

    // 2. Nobody linked it. Only an address the provider verified may create an
    //    account, and an address that already belongs to one never joins the
    //    identity to it: its holder links the provider from account settings.
    if (!identity.emailVerified || !identity.email) return { ok: false, reason: 'unverified' };
    const existing = await this.deps.resolveCustomerByEmail(identity.email);
    if (existing?.blocked) return { ok: false, reason: 'blocked' };
    if (existing) return { ok: false, reason: 'link_required' };

    // Feature 154 (D6) — a new account is created for the channel the sign-in
    // was started on, and only where that channel is open to anonymous
    // visitors: on a closed store individual self-registration is refused, and
    // a provider sign-in is not a second way to it. Asked before anything is
    // written, so a refusal leaves no account, no Organization and no link
    // behind.
    const salesChannelId = context.salesChannelId;
    if (
      salesChannelId === null ||
      !(await this.newAccountAdmission.admitsNewAccount(salesChannelId))
    ) {
      return { ok: false, reason: 'sales_channel_sign_in_required' };
    }
    const account = await this.deps.autoCreateCustomer(identity.email, {
      salesChannelId,
      ...(context.preferredLanguage ? { preferredLanguage: context.preferredLanguage } : {}),
    });
    if (!account) return { ok: false, reason: 'registration_disabled_in_channel' };
    // `customer_accounts` created the account, and recorded it, on its own
    // Command's transaction; this one writes and records the link.
    await this.commandBus.run(
      makeSocialSignInLinkCommand('mfa.social_account_created', { subjectType: 'customer', subjectId: account.id }, identity),
    );
    return { ok: true, subjectId: account.id, organizationId: account.organizationId ?? null };
  }

  async signInAdmin(identity: OAuthIdentity): Promise<SocialSignInResult> {
    if (!identity.emailVerified || !identity.email) return { ok: false, reason: 'unverified' };
    const account = await this.deps.resolveAdminByEmail(identity.email);
    if (!account) return { ok: false, reason: 'no_account' };
    await this.commandBus.run(
      makeSocialSignInLinkCommand('mfa.social_linked', { subjectType: 'admin', subjectId: account.id }, identity),
    );
    return { ok: true, subjectId: account.id, organizationId: null };
  }

  /**
   * A customer signing in through the identity they linked, with the e-mail
   * address the link already holds: only the time of use moves.
   */
  async #touchLink(em: EntityManager, link: MfaSocialIdentity): Promise<void> {
    // command-coverage-ignore: last-used bookkeeping on a link the account
    // holder made, at their own sign-in; nothing else of the link changes, and
    // this sign-in records no entry, as it never has.
    link.lastUsedAt = new Date();
    await em.flush();
  }
}
