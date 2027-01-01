import type { EntityManager } from '@mikro-orm/postgresql';
import { Organization } from '../entities/organization.entity.js';
import { withCallerOptions, type CallerOptions, type CommandBus } from '@endora-commerce/platform/commands';
import type { CustomerAccountReadPort, EmailMailerPort, OrganizationModerationTrigger } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { noopOrgTemplateEmail, type OrgTemplateEmail } from './org-template-email.js';
import { ownMailChannelId } from './mail-channel.js';
import { predefinedRoleIdOn } from './organization-role-store.js';
import { accountMessageLanguage, isUuidShape } from '@endora-commerce/contracts';
import { makeApproveOrganizationCommand } from '../commands/approve-organization.command.js';
import type { RecordModerationEvaluationResult } from '../commands/record-moderation-evaluation.command.js';
import { evaluateOrganizationModeration, type ModerationPolicyCollaborators } from './organization-moderation-policy.js';
import { makeRejectOrganizationCommand } from '../commands/reject-organization.command.js';
import { makeBlockOrganizationCommand } from '../commands/block-organization.command.js';
import { makeUnblockOrganizationCommand } from '../commands/unblock-organization.command.js';

export {
  OrganizationNotFoundError,
  OrganizationStatusGuardError,
  OrganizationVersionMismatchError,
} from './organization-moderation-errors.js';

/**
 * OrganizationModerationService — owns every status transition on the
 * Organization entity (feature 026 US1 + US3).
 *
 * Lifecycle (see `data-model.md` §3 state diagram):
 *   pending_verification -> active   via approve()
 *   pending_verification -> rejected via reject(reason)
 *   active               -> blocked  via block(reason?)
 *   blocked              -> active   via unblock()
 *
 * Every transition is one Command on the bus (`specs/186-aggregate-ports/`
 * T026; `commands/{approve,reject,block,unblock}-organization.command.ts`):
 * the status write and its audit entry commit together under the ambient
 * actor, and `organization.status_changed.v1` (with the status left and the
 * operator's reason, issue #1620) dispatches once, on commit, so the notifier
 * and downstream consumers (pricing cache, sales-rep dashboards) can react.
 * Each write is gated by the Organization's `version` column — mismatch raises
 * `OrganizationVersionMismatchError` which routes map to HTTP 409 with
 * `currentVersion` in the body. The customer notice is sent by
 * {@link OrganizationModerationService.notifyStatusChanged}, this module's
 * subscriber of the event, after the commit, best effort.
 *
 * The service also exposes `evaluateModeration(orgId, trigger)` — invoked by
 * this module's subscribers after a self-registration and after a deferred
 * registry lookup resolves — which evaluates the `organizations.moderation`
 * policy, whose default rule is the moderation-mode setting
 * (`organizations.moderation.mode`), and records the decision
 * (`specs/188-policy-points/` WP-B).
 *
 * Customer email notifications (approval, rejection) go through the
 * admin-editable transactional template of the channel the company registered
 * on, in the recipient's language, and fall back to the English in-code builders below
 * only when the platform holds no definition for the code. The recipient is
 * the Organization's first Customer account holding its *Administrator* role
 * (`specs/170-organization-roles/` WP-03), read through `customer_accounts`'
 * published port (feature 075, D-87).
 */
/**
 * The actor is not an option: it is the ambient one the Command Bus resolves —
 * the administrator of the request, or `system` under `withSystemScope`.
 * `expectedVersion` is optional (`specs/186-aggregate-ports/` research R-16.6):
 * the admin routes always send it; absent, the transition applies to the
 * version it reads and the status guard still applies. `source` and
 * `extensions` are `organizationCommandPort`'s ({@link CallerOptions}).
 */
export interface ApproveOptions extends CallerOptions {
  expectedVersion?: number | undefined;
}

export interface RejectOptions extends CallerOptions {
  expectedVersion?: number | undefined;
  reason: string;
  notifyCustomerEmail?: boolean | undefined;
}

export interface BlockOptions extends CallerOptions {
  expectedVersion?: number | undefined;
  reason?: string | null | undefined;
}

export interface UnblockOptions extends CallerOptions {
  expectedVersion?: number | undefined;
}

/** What the notice subscriber reads off `organization.status_changed.v1`. */
export interface ModerationStatusChange {
  readonly organizationId: string;
  readonly newStatus: string;
  readonly previousStatus: string;
  readonly reason: string | null;
  readonly notifyCustomer: boolean;
}

export class OrganizationModerationService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Runs the four moderation Commands; audit entry and event are the bus's. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly mailer: EmailMailerPort,
    /**
     * `customer_accounts`' published read, for the one question this service
     * asks it: who receives the approval or rejection message.
     */
    private readonly customerAccounts: CustomerAccountReadPort,
    /**
     * The moderation policy (`specs/188-policy-points/` WP-B): the evaluator
     * of `organizations.moderation`, whose default rule reads the moderation
     * setting, and the channel reader its input needs. Absent in a composition
     * that binds no policy, where {@link evaluateModeration} does nothing.
     */
    private readonly moderationPolicy: ModerationPolicyCollaborators | undefined,
    /**
     * The transactional-template seam, which is where the language comes from.
     *
     * Defaulted to the no-op rather than made required so a composition that
     * does not wire it keeps sending — silence would be worse than the
     * fallback language, which is the whole argument for keeping the in-code
     * builders below.
     */
    private readonly templateEmail: OrgTemplateEmail = noopOrgTemplateEmail,
    /** The sales channels a company is connected to now; absent, the e-mails go out on the default channel. */
    private readonly connectedChannels?: (
      organizationId: string,
    ) => Promise<ReadonlyArray<{ readonly id: string; readonly active: boolean }>>,
    /** The channel a notice goes out for, the default one for `null`: which languages it offers. */
    private readonly channelOf?: (
      salesChannelId: string | null,
    ) => Promise<{ readonly languages: readonly string[]; readonly defaultLanguage: string } | null>,
  ) {}

  /**
   * Evaluate the moderation policy for a pending Organization
   * (`specs/188-policy-points/` FR-035, FR-036) — invoked by this module's
   * subscribers of `organization.registered.v1` (trigger `registered`) and
   * `organization.tax_id_validation.resolved.v1` (trigger
   * `registry_lookup_resolved`), each under a named system scope, so the
   * record and any approval are the `system` actor's.
   *
   * The moderation setting is the policy's default rule, so with no
   * contributed rule `auto` still approves — through the approve Command, now
   * as a child of `organization.moderation.record_evaluation`, with the source
   * `organizations.moderation` — and `manual` still holds (FR-045). Either
   * way the evaluation is recorded. A resolved lookup is acted on only when a
   * contributed rule took part: the default rule alone is not applied again,
   * so a lookup resolving never approves where it did not before WP-B.
   * Returns `null` when nothing was recorded: the Organization is missing or
   * not pending, the decision was refused, or a resolved lookup met no
   * contributed rule.
   */
  async evaluateModeration(
    organizationId: string,
    trigger: OrganizationModerationTrigger,
  ): Promise<RecordModerationEvaluationResult | null> {
    if (!this.moderationPolicy) return null;
    return evaluateOrganizationModeration(
      {
        ...this.moderationPolicy,
        emFactory: this.emFactory,
        commandBus: this.commandBus,
        customerAccounts: this.customerAccounts,
      },
      organizationId,
      trigger,
    );
  }

  async approve(organizationId: string, options: ApproveOptions = {}): Promise<Organization> {
    return this.commandBus.run(
      withCallerOptions(
        makeApproveOrganizationCommand({ organizationId, ...versionOf(options) }),
        options,
      ),
    );
  }

  async reject(organizationId: string, options: RejectOptions): Promise<Organization> {
    if (!options.reason || options.reason.trim().length === 0) {
      throw new Error('OrganizationModerationService.reject: reason is required.');
    }
    return this.commandBus.run(
      withCallerOptions(
        makeRejectOrganizationCommand({
          organizationId,
          ...versionOf(options),
          reason: options.reason,
          notifyCustomer: options.notifyCustomerEmail !== false,
        }),
        options,
      ),
    );
  }

  async block(organizationId: string, options: BlockOptions = {}): Promise<Organization> {
    return this.commandBus.run(
      withCallerOptions(
        makeBlockOrganizationCommand({ organizationId, ...versionOf(options), reason: options.reason ?? null }),
        options,
      ),
    );
  }

  async unblock(organizationId: string, options: UnblockOptions = {}): Promise<Organization> {
    return this.commandBus.run(
      withCallerOptions(makeUnblockOrganizationCommand({ organizationId, ...versionOf(options) }), options),
    );
  }

  /**
   * The customer notice of a moderation transition — this module's subscriber
   * of `organization.status_changed.v1` (`specs/186-aggregate-ports/` research
   * R-16.4). It was sent by {@link approve} and {@link reject} after their
   * `commandBus.run` returned, which a transition run as a **child** Command
   * (`specs/188-policy-points/`) never reaches; the event dispatches once, on
   * the commit of whichever Command ran it. An approval (from
   * `pending_verification`) and a rejection the caller did not silence are
   * told; nothing else is.
   *
   * Best effort: the transition has committed, and nothing raised here reaches
   * it — a failure is logged and swallowed.
   */
  async notifyStatusChanged(change: ModerationStatusChange): Promise<void> {
    if (!change.notifyCustomer) return;
    const approved = change.newStatus === 'active' && change.previousStatus === 'pending_verification';
    const rejected = change.newStatus === 'rejected';
    if (!approved && !rejected) return;
    await this.afterCommit(async () => {
      if (!isUuidShape(change.organizationId)) return;
      // `refresh`: the request's unit of work may hold the row as it was read
      // before the transition, and the message id names the version it left.
      const org = await this.emFactory().findOne(Organization, { id: change.organizationId }, { refresh: true });
      if (!org) return;
      if (approved) {
        await this.notifyCustomer(org, {
          code: 'organization_approved',
          variables: { organizationName: org.name },
          fallbackSubject: 'Your organization has been verified',
          fallbackText: `Hi,\n\nOrganization "${org.name}" has been verified successfully and can now place Orders and Requests for Quotation.\n\nThank you.`,
          messageIdSuffix: 'approved',
        });
        return;
      }
      const reason = change.reason ?? '';
      await this.notifyCustomer(org, {
        code: 'organization_rejected',
        variables: { organizationName: org.name, reason },
        fallbackSubject: 'Organization registration rejected',
        fallbackText: `Hi,\n\nUnfortunately, the registration of organization "${org.name}" was rejected for the following reason:\n\n${reason}\n\nIf you have any questions, please contact the platform administrators.`,
        messageIdSuffix: 'rejected',
      });
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  /**
   * Work that follows a committed transition — the customer e-mail. Best
   * effort: the transition has already happened and is not undone by a
   * notice that fails (the mailer is idempotent via messageId).
   */
  private async afterCommit(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      // Customer email is best-effort. The transition has already happened.
      console.warn('[organizations] the moderation e-mail could not be sent', err);
    }
  }

  /** The channel whose template the company's e-mail uses ({@link ownMailChannelId}). */
  private async noticeChannelOf(org: Organization): Promise<string | null> {
    return ownMailChannelId(org, (await this.connectedChannels?.(org.id)) ?? []);
  }

  private async notifyCustomer(
    org: Organization,
    input: {
      /** The transactional-email code this message is rendered from. */
      code: string;
      /** The values that sentence interpolates — never a composed sentence. */
      variables: Record<string, unknown>;
      /** English, and reached only when the platform holds no definition. */
      fallbackSubject: string;
      fallbackText: string;
      messageIdSuffix: string;
    },
  ): Promise<void> {
    /**
     * Feature 075 (D-87) — `customer_accounts`' port, where this was a
     * `getConnection().getKnex().raw('select "email" from "customer_accounts" …')`.
     * Raw SQL names no import specifier, so the reach compiled and returned
     * rows while every boundary check read clean.
     *
     * **The system scope is load-bearing and is not incidental to the port.**
     * `CustomerAccount` is `@OrgScoped`, so the read carries the acting
     * admin's tenant filter, and a moderator with an `allowed-set` context has
     * by definition not been assigned the organisation they are approving —
     * it is still `pending_verification`. Filtered, the lookup would find no
     * recipient and the approval mail would silently not go out. The raw
     * statement crossed organisations by bypassing the filter entirely and
     * telling nobody; `withSystemScope` crosses them the sanctioned way
     * (Constitution XI, FR-005), with a reason and one audit record.
     *
     * `listByOrganization` orders by role then creation date, so the first
     * holder of the *Administrator* role in the result is the earliest
     * created one. The role is this module's own row, read on its own unit of
     * work (`specs/170-organization-roles/` WP-03); the legacy column is not.
     */
    const members = await withSystemScope(
      'organizations: notify the moderated organisation of its status change',
      () => this.customerAccounts.listByOrganization(org.id, { activeOnly: true }),
    );
    const administratorRoleId = await predefinedRoleIdOn(this.emFactory(), org.id, 'administrator');
    const administrator = members.find((m) => m.organizationRoleId === administratorRoleId);
    if (!administrator?.email) return;
    const recipient = administrator.email;
    const messageId = `organization.${input.messageIdSuffix}.${org.id}.${org.version}`;
    const meta = { organizationId: org.id, kind: input.messageIdSuffix };

    /**
     * Issue #3107 — the buyer's own language, recorded on the account at
     * registration (#652), and the template of the channel the company
     * registered on. Not the request's: this runs after the commit, and the
     * request, where there is one, is the moderating administrator's. An account
     * without a recorded language, or with one the channel does not offer (issue
     * #3346), reads the channel's default.
     *
     * `trySend` answers `false` only for a code with no definition, and then
     * the English builders below send. A message that silently fails to go out
     * is worse than one in a language the recipient did not choose.
     */
    const salesChannelId = await this.noticeChannelOf(org);
    const sentViaTemplate = await this.templateEmail.trySend({
      code: input.code,
      to: recipient,
      messageId,
      variables: input.variables,
      meta,
      salesChannelId,
      language: this.channelOf
        ? accountMessageLanguage(await this.channelOf(salesChannelId), administrator.preferredLanguage)
        : administrator.preferredLanguage,
    });
    if (sentViaTemplate) return;

    const outcome = await this.mailer.send({
      messageId,
      to: recipient,
      subject: input.fallbackSubject,
      text: input.fallbackText,
      meta,
    });
    // Only the transport's refusal is named here. `logged` (issue #186) is the
    // console driver saying no mail server is configured: it has already
    // written the message to the log itself, and the delivery record says so.
    if (outcome.status === 'suppressed') {
      // The moderation transition has committed and this notification runs
      // after it, so the non-send is named rather than raised — D-59's record
      // is what survives to answer "was the customer told".
      console.warn('[organizations] the moderation e-mail was not sent', {
        organizationId: org.id,
        kind: input.messageIdSuffix,
        reason: outcome.reason,
      });
    }
  }
}

/** The version a transition compares against, when the caller read one. */
function versionOf(options: { expectedVersion?: number | undefined }): { expectedVersion?: number } {
  return options.expectedVersion !== undefined ? { expectedVersion: options.expectedVersion } : {};
}
