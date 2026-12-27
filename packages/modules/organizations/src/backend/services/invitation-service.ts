import { createHash, randomBytes } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  DEFAULT_SALES_CHANNEL_TIME_ZONE,
  ERROR_CODES,
  normalizeEmailAddress,
  type BuyerSelfServiceCallGrant,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type EmailMailerPort,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { Organization } from '../entities/organization.entity.js';
import { OrganizationInvitation } from '../entities/organization-invitation.entity.js';
import type { OrganizationRole } from '../entities/organization-role.entity.js';
import type { Command } from '@endora-commerce/platform/commands';
import { currentSalesChannel, messageLanguageOf } from '@endora-commerce/platform/kernel';
import { storefrontPagePathFor, type ChannelUrlFacts } from '@endora-commerce/contracts';
import { expiryDay } from '../email-templates/expiry-day.js';
import { buildInvitationEmail, invitationLinkOf } from '../email-templates/invitation.js';
import { makeAcceptOrganizationInvitationCommand } from '../commands/organization-invite-accept.command.js';
import { makeCreateOrganizationInvitationCommand } from '../commands/organization-invitation-create.command.js';
import { makeRevokeOrganizationInvitationCommand } from '../commands/organization-invitation-revoke.command.js';
import { noopOrgTemplateEmail, type OrgTemplateEmail } from './org-template-email.js';
import type { OrganizationsTranslate } from './organizations-prose.js';

/**
 * InvitationService (T173, FR-043).
 *
 * Rules:
 *   - An Organization's administrator invites by email and, optionally, a role
 *     **id** of that Organization — its *Member* role when none is named
 *     (`specs/170-organization-roles/` WP-03, FR-005). An address of an
 *     account of the inviting Organization is refused
 *     EMAIL_ALREADY_IN_ORGANIZATION. Any other address is invited, an
 *     account of another Organization included, so the storefront answer is
 *     the same for every address outside the Organization; such an
 *     invitation cannot be accepted, because the accept refuses an address
 *     that already has an account. Only an operator's caller asks for
 *     EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION instead.
 *   - A personal Organization cannot invite (feature 051) — refused first,
 *     before the role is resolved (owner ruling PR-3, R-34).
 *   - One pending invitation per (org, email) — partial unique index in
 *     migration 005 enforces this.
 *   - Creating and revoking run as the `organization_invitation.create` /
 *     `.revoke` Commands (Principle XIII; FR-065).
 *   - acceptByToken: anonymous flow that needs password + first/last name.
 *     Creates the CustomerAccount with the role the invitation names, then
 *     marks the invitation consumed as the `organization.invite_accept`
 *     Command (issue #2470).
 *   - Pending means neither accepted, revoked nor expired (FR-010a, PR-7).
 */

const INVITATION_TTL_DAYS = 14;

/** The predefined roles' English names — the in-code fallback e-mail is English. */
const PREDEFINED_ROLE_ENGLISH_NAMES: Readonly<Record<'administrator' | 'member', string>> = {
  administrator: 'Administrator',
  member: 'Member',
};

export interface InvitationResult {
  invitation: OrganizationInvitation;
  rawToken: string;
}

export interface InviteOptions {
  /**
   * Refuse an address that already belongs to an account of another
   * Organization with `409 EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION`. For the
   * operator's Admin UI, which sees every Organization anyway; a storefront
   * administrator's invitation leaves it off and gets the same answer for every
   * address outside their Organization.
   */
  readonly refuseAddressOfAnotherOrganization?: boolean;
  /**
   * Send the invitation for the invited company's own channel and not the request's: an operator's
   * request comes from the Admin UI, and the invitee is a buyer of the company's shop.
   */
  readonly onCompanyChannel?: boolean;
}

/** What the invitation takes from its sales channel: address, language prefix, language, template and wording. */
export type InvitationChannel = ChannelUrlFacts & { readonly id: string };

/**
 * `customer_accounts`' published read and write (feature 075, Phase C).
 *
 * An invitation is this module's row; the member it creates is that module's.
 * The membership pre-checks used to be `em.findOne`/`em.count` on its entity
 * and the accept used to `em.create` one, with a `hashPassword` imported from
 * `auth`.
 *
 * With `customer_accounts` off every invitation path fails closed — inviting a
 * member the platform cannot see, or accepting into an account it cannot
 * create, are both incoherent rather than degraded.
 */
export interface InvitationAccountPorts {
  read: CustomerAccountReadPort;
  /** The accept's account (`customer_account.create`). */
  write: Pick<CustomerAccountCommandPort, 'create'>;
}

export interface InvitationServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly accounts: InvitationAccountPorts;
  /** Runs the invitation Commands: create, revoke and accept (Principle XIII). */
  readonly commandBus: { run<T>(command: Command<T>): Promise<T> };
  readonly mailer?: EmailMailerPort | null;
  /** The address the redemption link starts with, for the sales channel the invitation is sent on (issue #3206). */
  readonly acceptBaseUrlFor?: (salesChannelId: string | null) => Promise<string>;
  /** The time zone a channel writes its dates in (issue #2991). Absent, the setting's default. */
  readonly timeZone?: (salesChannelId: string | null) => Promise<string>;
  readonly templateEmail?: OrgTemplateEmail;
  /**
   * This module's bundle, for the role label the template e-mail shows
   * (#667, FR-008). Absent, the English label.
   */
  readonly translate?: OrganizationsTranslate;
  /**
   * The channel an e-mail to a customer of the Organization is written on when no request names one
   * ({@link InviteOptions.onCompanyChannel}). Absent, none: English, without a language prefix.
   */
  readonly companyChannel?: (organizationId: string) => Promise<InvitationChannel | null>;
  /**
   * `specs/189-command-middleware/` D-296.15 — this module's grant to claim
   * `customer_account.create` as the invitee's own write, from
   * `ctx.buyerSelfServiceCallGrant` in `registerModule`. Passed as the
   * account create's `buyerSelfService` option, which the owner checks.
   */
  readonly buyerSelfService: BuyerSelfServiceCallGrant;
}

export class InvitationService {
  private readonly mailer: EmailMailerPort | null;
  private readonly templateEmail: OrgTemplateEmail;

  constructor(private readonly deps: InvitationServiceDeps) {
    this.mailer = deps.mailer ?? null;
    this.templateEmail = deps.templateEmail ?? noopOrgTemplateEmail;
  }

  async invite(
    actor: { organizationId: string; customerAccountId?: string | null },
    input: { email: string; roleId?: string },
    options: InviteOptions = {},
  ): Promise<InvitationResult> {
    const em = this.deps.emFactory();
    // This module keeps a row of its own on the same address, so it folds it
    // the same way the account table does rather than by a private rule.
    const invitedEmail = normalizeEmailAddress(input.email);

    // Feature 051 — a personal (B2C) organization is single-member by
    // definition; it cannot invite additional members. First, before the role
    // is resolved (owner ruling PR-3): its administrator is answered by the
    // Organization's kind, whatever role id it sent.
    const actorOrg = await em.findOne(Organization, { id: actor.organizationId });
    if (actorOrg?.isPersonal) {
      // Issue #629 (#86) — the organization refuses a well-formed request: a
      // code of its own, the token naming the action.
      throw new HttpError(
        422,
        ERROR_CODES.ORGANIZATION_PERSONAL,
        'A personal (individual) account cannot invite members.',
        { code: 'invite', organizationId: actorOrg.id },
      );
    }

    // Pre-check existing membership. The inviting Organization's own member
    // is refused: its administrator reads that member in the members list
    // anyway. An account of another Organization is refused only when the
    // caller asks — otherwise the address is invited like any other.
    const existingByEmail = await this.deps.accounts.read.findByEmail(invitedEmail);
    if (existingByEmail) {
      if (existingByEmail.organizationId === actor.organizationId) {
        throw new HttpError(
          409,
          ERROR_CODES.EMAIL_ALREADY_IN_ORGANIZATION,
          'This email already belongs to a member of your organization.',
        );
      }
      if (options.refuseAddressOfAnotherOrganization) {
        throw new HttpError(
          409,
          ERROR_CODES.EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION,
          'This email belongs to a member of another organization.',
        );
      }
    }

    // One channel for all of the e-mail. Read before anything is written, so a failure leaves no invitation behind.
    const channel: InvitationChannel | null =
      (options.onCompanyChannel ? null : currentSalesChannel()) ??
      (await this.deps.companyChannel?.(actor.organizationId)) ??
      null;

    const rawToken = randomBytes(32).toString('base64url');
    const { invitation, role } = await this.deps.commandBus.run(
      makeCreateOrganizationInvitationCommand({
        organizationId: actor.organizationId,
        invitedByCustomerAccountId: actor.customerAccountId ?? null,
        email: invitedEmail,
        roleId: input.roleId,
        tokenHash: sha256Hex(rawToken),
        expiresAt: new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1_000),
      }),
    );

    if (this.mailer || this.templateEmail !== noopOrgTemplateEmail) {
      const organization = actorOrg ?? (await em.findOne(Organization, { id: actor.organizationId }));
      const inviter = actor.customerAccountId
        ? await this.deps.accounts.read.findById(actor.customerAccountId)
        : null;
      const inviterName = inviter
        ? [inviter.firstName, inviter.lastName].filter(Boolean).join(' ').trim() || inviter.email
        : 'Platform support';
      const organizationName = organization?.name ?? 'your organization';
      const acceptUrl = invitationLinkOf({
        rawToken,
        acceptBaseUrl: (await this.deps.acceptBaseUrlFor?.(channel?.id ?? null)) ?? 'https://storefront.local',
        // Feature 167 — the invitee's language is not known: the channel default.
        pagePath: (path) => storefrontPagePathFor({ path, channel }),
      });
      const timeZone = (await this.deps.timeZone?.(channel?.id ?? null)) ?? DEFAULT_SALES_CHANNEL_TIME_ZONE;
      const message = buildInvitationEmail({
        invitationId: invitation.id,
        inviteeEmail: invitation.email,
        inviterName,
        organizationName,
        // The in-code builder writes English, so it shows the English label.
        roleLabel: await this.roleLabel(role, 'en', channel),
        organizationRoleId: invitation.organizationRoleId,
        expiresAt: invitation.expiresAt,
        timeZone,
        acceptUrl,
      });
      const sentViaTemplate = await this.templateEmail.trySend({
        code: 'organization_invitation',
        to: invitation.email,
        messageId: message.messageId,
        variables: {
          organizationName,
          inviterName,
          // #667 — the role's own label, in the language the template is sent in.
          roleLabel: await this.roleLabel(role, channel ? messageLanguageOf(channel.defaultLanguage) : 'en', channel),
          acceptUrl,
          expiresOn: expiryDay(invitation.expiresAt, channel?.defaultLanguage ?? 'en', timeZone),
        },
        meta: message.meta,
        salesChannelId: channel?.id ?? null,
        language: channel?.defaultLanguage ?? null,
      });
      if (!sentViaTemplate && this.mailer) {
        const outcome = await this.mailer.send(message);
        // Only the transport's refusal is named here. `logged` (issue #186) is the
        // console driver saying no mail server is configured: it has already
        // written the message to the log itself, and the delivery record says so.
        if (outcome.status === 'suppressed') {
          // This method answers the invitation, not the message, so the
          // non-send is named rather than returned — and since D-59 the same
          // fact is a row an operator can read after the log has rotated.
          console.warn('[organizations] the invitation e-mail was not sent', {
            invitationId: invitation.id,
            reason: outcome.reason,
          });
        }
      }
    }

    return { invitation, rawToken };
  }

  /**
   * Lists every pending invitation on the actor's organization: neither
   * accepted, revoked nor expired — the acceptance path's own test of expiry
   * (FR-010a, owner ruling PR-7, research R-37). An expired invitation cannot
   * be accepted, so listing it would tell the administrator a colleague is
   * about to join who cannot.
   */
  async listPending(actor: { organizationId: string }): Promise<OrganizationInvitation[]> {
    const em = this.deps.emFactory();
    return em.find(
      OrganizationInvitation,
      {
        organizationId: actor.organizationId,
        consumedAt: null,
        revokedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { orderBy: { createdAt: 'desc' } },
    );
  }

  async revoke(
    actor: { organizationId: string },
    invitationId: string,
  ): Promise<void> {
    await this.deps.commandBus.run(
      makeRevokeOrganizationInvitationCommand(
        { accounts: this.deps.accounts.read },
        { organizationId: actor.organizationId, invitationId },
      ),
    );
  }

  /** A role's label (FR-008): a predefined role's name in `language`, a custom role's own name. */
  private async roleLabel(
    role: Pick<OrganizationRole, 'kind' | 'name'>,
    language: TranslationLanguage,
    channel: InvitationChannel | null,
  ): Promise<string> {
    if (role.kind === 'custom') return role.name ?? '';
    const english = PREDEFINED_ROLE_ENGLISH_NAMES[role.kind];
    if (!this.deps.translate) return english;
    const key = `organizationRoles.${role.kind}.name`;
    const text = await this.deps.translate(key, language, undefined, { channel: channel?.id ?? null });
    return text === key || text === `organizations.${key}` ? english : text;
  }

  /**
   * Issue #3411 — whether `acceptByToken` would take this token: an invitation with that token
   * exists, and is neither redeemed, revoked nor expired. Reads only. The account and Organization
   * checks of `acceptByToken` are left to it, so a usable link can still be refused on submit, with
   * the reason that refusal names.
   */
  async isUsable(rawToken: string): Promise<boolean> {
    const em = this.deps.emFactory();
    const invitation = await em.findOne(OrganizationInvitation, { tokenHash: sha256Hex(rawToken) });
    return (
      invitation !== null &&
      !invitation.consumedAt &&
      !invitation.revokedAt &&
      invitation.expiresAt.getTime() > Date.now()
    );
  }

  /**
   * The account insert and the invitation's `consumedAt` were one flush until
   * feature 075's Phase C, and they are two units of work now: the account is
   * `customer_accounts`' row, the invitation is this module's, and no port
   * parameter may be a unit of work (D-78). The two modules share no foreign
   * key between *these* two rows, so D-78's second answer does not apply and
   * the seam is split rather than declared.
   *
   * The account is created **first**, deliberately. If the consume then fails,
   * the buyer has the account they just set a password for and can sign in;
   * what is left behind is a pending invitation an org admin can revoke. The
   * other order loses the account instead, which is the half that cannot be
   * recovered from the screen the buyer is looking at.
   */
  async acceptByToken(
    rawToken: string,
    input: {
      password: string;
      firstName: string;
      lastName: string;
      /**
       * Issue #652 (D-292) — the invitee's own language, from the accepting
       * request and resolved against its channel. Absent, none.
       */
      preferredLanguage?: string | null;
    },
  ): Promise<{ customerAccount: CustomerAccountRecord }> {
    const em = this.deps.emFactory();
    const tokenHash = sha256Hex(rawToken);
    const invitation = await em.findOne(OrganizationInvitation, { tokenHash });
    if (!invitation || invitation.consumedAt || invitation.revokedAt) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Invitation is invalid or has already been consumed.',
      );
    }
    if (invitation.expiresAt.getTime() <= Date.now()) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Invitation has expired.',
      );
    }

    // FR-041: at most one CustomerAccount per email installation-wide. The
    // owner re-checks inside `create`; this one keeps the invitation
    // unconsumed when the address is already taken.
    const existing = await this.deps.accounts.read.findByEmail(invitation.email);
    if (existing) {
      throw new HttpError(
        409,
        ERROR_CODES.EMAIL_ALREADY_REGISTERED,
        'An account with this email already exists.',
      );
    }
    const organization = await em.findOne(Organization, { id: invitation.organizationId });
    if (!organization) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization no longer exists.');
    }

    const customer = await this.deps.accounts.write.create(
      {
        organizationId: invitation.organizationId,
        email: invitation.email,
        password: input.password,
        firstName: input.firstName,
        lastName: input.lastName,
        // The role the invitation names (`specs/170-organization-roles/`
        // data-model §3).
        organizationRoleId: invitation.organizationRoleId,
        // Accepting an invitation implies a confirmed address: it was delivered
        // to that address.
        emailVerified: true,
        preferredLanguage: input.preferredLanguage ?? null,
      },
      // `specs/193-admin-form-extensions/` D-300.10 — the invitee's own
      // storefront write, run anonymously: a deployment's tightened field rule
      // binds operators, not the buyer accepting (D-300.3). Claimed with this
      // module's grant (`specs/189-command-middleware/` D-296.15).
      { buyerSelfService: this.deps.buyerSelfService },
    );
    // Issue #2470 — the consumption and its one entry, the account and the
    // role by id (D-288), commit together on the bus.
    await this.deps.commandBus.run(
      makeAcceptOrganizationInvitationCommand({
        invitationId: invitation.id,
        organizationId: invitation.organizationId,
        customerAccountId: customer.id,
      }),
    );

    return { customerAccount: customer };
  }

  /**
   * Latest unconsumed token id — exposed only by the test probe so
   * integration tests can complete the accept step without the email.
   */
  async latestUnconsumedTokenInvitationId(): Promise<string | null> {
    const em = this.deps.emFactory();
    const row = await em.findOne(
      OrganizationInvitation,
      { consumedAt: null, revokedAt: null },
      { orderBy: { createdAt: 'desc' } },
    );
    return row?.id ?? null;
  }
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
