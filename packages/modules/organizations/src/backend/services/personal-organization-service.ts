import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CustomerAccountMemberWritePort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  MEMBERSHIP_CHANGE_SOURCES,
  type MembershipPort,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { AuditPort, SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import {
  makeProvisionPersonalOrganizationCommand,
  type ProvisionPersonalOrganizationInput,
} from '../commands/provision-personal-organization.command.js';
import { Organization } from '../entities/organization.entity.js';
import { anyRowExists } from './scheduled-work-probe.js';
// Issue #2039 — the scrub's erasure Command.
import { makeAnonymizePersonalOrganizationCommand } from '../commands/anonymize-personal-organization.command.js';

/**
 * `customer_accounts`' own read and write of the row this service binds to an
 * Organization (feature 075, Phase C). The three sites they replace were
 * `em.findOne`, `em.count` and a field assignment on that module's entity.
 *
 * With `customer_accounts` off both fail closed, which is the only coherent
 * answer: provisioning a personal Organization for an account the platform
 * cannot see would create a tenant with no member.
 */
export interface PersonalOrganizationAccountPorts {
  read: CustomerAccountReadPort;
  write: CustomerAccountMemberWritePort;
  /**
   * `specs/191-membership-join-requests/` T026a — the repair arm of
   * {@link PersonalOrganizationService.ensureForCustomerAccountId} binds
   * through the membership Command. Only the published
   * `personalOrganizationPort` composition runs that arm; a composition that
   * never repairs may leave it out.
   */
  membership?: Pick<MembershipPort, 'detachToPersonal'>;
}

/**
 * The name a scrubbed personal organisation is renamed to. It matches the one
 * `customer_accounts` writes over the member's own first and last name,
 * because a personal organisation's name *is* that person's name.
 */
export const ANONYMIZED_ORGANIZATION_NAME = 'Deleted customer';

/** What each blanked line of a scrubbed registered address reads. */
export const ANONYMIZED_ADDRESS_FIELD = '-';

/**
 * Whether every part of the personal-organisation scrub is already written.
 *
 * Issue #802 added the legal name, the order-confirmation recipients and the
 * custom field values; issue #843 the block and rejection reasons, which are
 * free text an operator wrote about the person. An organisation scrubbed
 * before either answers `false` here — and what makes the next run reach it is
 * {@link incompletelyScrubbedRows}, which puts it back on the retention
 * sweep's work list (issue #923). The account work list alone never did: an
 * account an earlier release anonymised is not due again. No backfill is
 * needed.
 *
 * **A field added to the scrub is added here and to
 * {@link incompletelyScrubbedRows}.** The two must agree field by field;
 * `backend/test/integration/customers/customer-deletion-service.test.ts` I-21
 * fails when they do not.
 */
export function isFullyScrubbed(org: Organization): boolean {
  const address = org.registeredAddress;
  return (
    org.name === ANONYMIZED_ORGANIZATION_NAME &&
    address.street === ANONYMIZED_ADDRESS_FIELD &&
    address.city === ANONYMIZED_ADDRESS_FIELD &&
    address.postalCode === ANONYMIZED_ADDRESS_FIELD &&
    org.legalName == null &&
    (org.orderConfirmationEmails ?? []).length === 0 &&
    Object.keys(org.customFieldValues ?? {}).length === 0 &&
    org.blockedReason == null &&
    org.rejectedReason == null &&
    org.deletedAt != null
  );
}

/**
 * A set of rows as a `from … where …` and its parameters — the `WorkRows`
 * shape of the `scheduled-work-probe.ts` copies, so a probe of this module can
 * take the same statement as it stands.
 */
export interface OrganizationRows {
  /** Starts at `from`. No select list, no trailing `limit` or locking clause. */
  readonly from: string;
  readonly params: readonly unknown[];
}

/**
 * Issue #923 — the personal organisations a scrub has reached that do not hold
 * all of it: the scrub's signature (personal, and carrying its name, which
 * every rule since feature 051 writes in the scrub transaction) and the
 * negation of {@link isFullyScrubbed}, in one statement over this module's own
 * table.
 *
 * **A field added to the scrub is added here and to {@link isFullyScrubbed}.**
 * The JSON columns read the way the entity's fallbacks do: a `null` list or
 * bag counts as empty, and a missing address line as not blanked.
 *
 * Built per call, so no caller shares a statement object with another.
 */
export function incompletelyScrubbedRows(): OrganizationRows {
  return {
    from:
      `from "organizations" where "is_personal" = true and "name" = ? and (` +
      [
        `"legal_name" is not null`,
        `"blocked_reason" is not null`,
        `"rejected_reason" is not null`,
        `coalesce(nullif("order_confirmation_emails", 'null'::jsonb), '[]'::jsonb) <> '[]'::jsonb`,
        `coalesce(nullif("custom_field_values", 'null'::jsonb), '{}'::jsonb) <> '{}'::jsonb`,
        `("registered_address"->>'street') is distinct from ?`,
        `("registered_address"->>'city') is distinct from ?`,
        `("registered_address"->>'postalCode') is distinct from ?`,
        `"deleted_at" is null`,
      ].join(' or ') +
      `)`,
    params: [
      ANONYMIZED_ORGANIZATION_NAME,
      ANONYMIZED_ADDRESS_FIELD,
      ANONYMIZED_ADDRESS_FIELD,
      ANONYMIZED_ADDRESS_FIELD,
    ],
  };
}

/**
 * Feature 051 — provisions and guards single-member Personal Organizations for
 * B2C (individual) customers. One provisioning rule, reused by live registration
 * and the backfill migration's mental model (the migration duplicates the SQL).
 */
export class PersonalOrganizationService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * Required since `customers`' Phase-C cut: the `ensureFor` overload that
     * needed neither port — it took the caller's managed `CustomerAccount` and
     * its `EntityManager` — went with that cut, and every method left reads
     * this module's neighbour through its ports.
     */
    private readonly accounts: PersonalOrganizationAccountPorts,
    /**
     * Feature 075 — `anonymizeIfOrphaned` recorded the scrub through it. Since
     * issue #2039 the scrub is a Command and the bus writes its entry, so no
     * method reads this; the parameter stays so every composition keeps its
     * shape.
     */
    _auditLog?: AuditPort,
    /**
     * Feature 154 — the kernel's audited channel-membership writer. An
     * Organization with no sales channel may shop nowhere, so a created one is
     * bound in the creating transaction: to the channel of the store the
     * account registered on, or to the system default without one (FR-017,
     * FR-019). Optional so a unit composition without it keeps working.
     */
    private readonly channelMembership?: Pick<
      SalesChannelMembershipPort,
      'bindToDefaultIfEmpty' | 'replaceChannelsForEntity'
    >,
    /**
     * `specs/193-admin-form-extensions/` D-300.31 — the bus the repair and the
     * detach-to-personal run `organization.personal.provision` on, as a root
     * Command under their caller's actor, so a deployment's field rules hold
     * them. Both production compositions pass it; a unit composition without
     * one cannot run those two paths. Issue #2039: the retention sweep's
     * scrub runs `organization.anonymized` on it too, under the sweep's
     * system scope.
     */
    private readonly commandBus?: { run<T>(command: Command<T>): Promise<T> },
    /**
     * The erasure grant of `organization.anonymized`
     * (`specs/189-command-middleware/` D-296.12), which this module's
     * `registerModule` received from `ctx.erasureGrant`. The scrub carries it;
     * absent, the composed bus refuses the scrub `COMMAND_ERASURE_UNBOUND`.
     */
    private readonly anonymization?: ErasureGrant,
  ) {}

  /**
   * `organization.personal.provision` (D-300.31) for this account — the one
   * place the personal organisation is written: a child of the caller's
   * Command when it runs through the caller's `ctx.run`, a root Command
   * otherwise. The write is `makeProvisionPersonalOrganizationCommand`'s.
   *
   * D-178 gave it a caller that has no account row yet: `customer_accounts`
   * inserts the account and its organisation in one transaction, so it passes
   * the id it is *about* to write and the name components it already holds.
   * Idempotent by the account link (`personalAccountId`,
   * `specs/177-tax-id-scope/` FR-003). There is deliberately no method that
   * runs the write off the bus (D-300.34): one would write an Organization
   * with no rule check and no audit.
   */
  provisionCommand(
    input: ProvisionPersonalOrganizationInput,
    options: { readonly child: boolean },
  ): Command<Organization> {
    return makeProvisionPersonalOrganizationCommand(
      { name: PersonalOrganizationService.personalName, ...(this.channelMembership ? { channelMembership: this.channelMembership } : {}) },
      input,
      options,
    );
  }

  /**
   * The account's personal organisation if it already exists, bound to the
   * default channel when it is in none — looked up **before** the provisioning
   * Command runs. That Command is a `create`-mode writer, so its field-rule
   * check holds every guarded key; a re-found row writes nothing and must not
   * be held to a rule as if it were created (#2037 review). The Command's own
   * look-up stays, as the race guard.
   */
  async #existingPersonal(customerAccountId: string): Promise<Organization | null> {
    const existing = await this.emFactory().findOne(Organization, { personalAccountId: customerAccountId });
    if (existing) await this.channelMembership?.bindToDefaultIfEmpty('organization', existing.id);
    return existing;
  }

  /** The bus the root paths run on, or a refusal naming the composition that forgot it. */
  #bus(): { run<T>(command: Command<T>): Promise<T> } {
    if (!this.commandBus) {
      throw new Error('[organizations] PersonalOrganizationService was composed without a command bus; the repair and the detach run organization.personal.provision on it (D-300.31), and the scrub runs organization.anonymized on it (#2039).');
    }
    return this.commandBus;
  }

  /** Name an individual's organization from their profile, falling back to the email local-part. */
  static personalName(
    account: Pick<CustomerAccountRecord, 'firstName' | 'lastName' | 'email'>,
  ): string {
    const full = `${account.firstName ?? ''} ${account.lastName ?? ''}`.trim();
    return full.length > 0 ? full : account.email.split('@')[0]!;
  }

  /**
   * Return the customer's organization, provisioning a personal one iff none is
   * linked. Idempotent by customer — a customer that already has an organization
   * is returned as-is (never a second personal org).
   *
   * **Since D-178 this repairs rather than provisions.** Every write path now
   * creates the account and its organisation in one transaction, so a live
   * account always has one and this method's provisioning arm is reached only by
   * a caller holding an account written before that ruling. It is kept because
   * it is idempotent and because `ensureForCustomerAccount` is a published port.
   */
  async ensureForCustomerAccountId(customerAccountId: string): Promise<Organization> {
    const accounts = this.#accounts();
    const em = this.emFactory();
    const account = await accounts.read.findById(customerAccountId);
    if (!account) {
      throw new HttpError(
        404,
        ERROR_CODES.NOT_FOUND,
        `Customer account ${customerAccountId} not found.`,
      );
    }
    if (account.organizationId) {
      const existing = await em.findOne(Organization, { id: account.organizationId });
      if (existing) return existing;
    }
    // `specs/191-membership-join-requests/` T026a — provision and bind in one
    // recorded Command, `customer_account.organization.change` in the mode
    // `detach_to_personal`, as the personal Organization's Administrator
    // (owner ruling PR-3), instead of a provisioning write plus the unaudited
    // `attachToOrganization`.
    if (!accounts.membership) {
      throw new Error('[organizations] PersonalOrganizationService was composed without membershipPort; the repair binds through it (191 T026a).');
    }
    const moved = await accounts.membership.detachToPersonal({
      customerAccountId: account.id,
      source: MEMBERSHIP_CHANGE_SOURCES.personalOrganizationRepair,
    });
    const org = await em.findOne(Organization, { id: moved.toOrganizationId });
    if (!org) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Organization ${moved.toOrganizationId} not found.`);
    return org;
  }

  /**
   * D-178 — the account's **own** personal organisation, whatever it currently
   * belongs to, provisioned if it has never existed.
   *
   * `unassign` on the admin customer screen is what wants it: an operator
   * detaching a member from a company used to write `organization_id = NULL`,
   * and the account it produced could never transact. The operation is now the
   * move it always meant, and this is the destination. The **binding** is not
   * written here — `customers` writes it through
   * `CustomerAccountLifecycleWritePort.detachToPersonalOrganization` once its
   * own authority and org-administrator-depletion guards have passed.
   */
  async provisionPersonalOrganizationFor(customerAccountId: string): Promise<Organization> {
    const account = await this.#accounts().read.findById(customerAccountId);
    if (!account) {
      throw new HttpError(
        404,
        ERROR_CODES.NOT_FOUND,
        `Customer account ${customerAccountId} not found.`,
      );
    }
    return (
      (await this.#existingPersonal(account.id)) ??
      (await this.#bus().run(this.provisionCommand({ ...account, customerAccountId: account.id }, { child: false })))
    );
  }

  /**
   * Feature 051, the other end of the same rule — the retention sweep's
   * cascade, moved here with `customers`' Phase-C cut.
   *
   * That module ran it by loading this module's `Organization`, renaming it,
   * blanking its registered address and stamping `deletedAt` — three writes on
   * a row it does not own, plus the audit entry describing them. The decision
   * is this module's: a personal organisation with no live member has nobody in
   * it and carries that person's name.
   *
   * **Convergent (issue #800).** The sweep writes the account's own scrub
   * *last*, so this may run before it, and again after a crash. It writes
   * whatever part of the scrub is still missing — the name, the registered
   * address, `deletedAt` — and answers the organisation whether or not it wrote
   * anything, so a re-run still reaches the saved addresses. An existing
   * `deletedAt` (an operator's soft-delete through the admin screen) is kept.
   * The scrub and its one `organization.anonymized` row commit in one
   * transaction, and that row is written only when something changed. Since
   * issue #2039 both are the bus's: the write is the declared erasure
   * {@link makeAnonymizePersonalOrganizationCommand}, which no deployment's
   * narrowed field rule refuses (constitution 4.7.0 XV).
   *
   * **What it clears (issue #802).** Besides the name and the address: the
   * legal name, the order-confirmation recipients — `orders` mails that list,
   * so a placeholder would receive mail — and **every** custom field value. A
   * personal organisation has one person behind it, and `custom_fields` has no
   * "personal" flag to clear by, so clearing the whole bag is the only rule
   * that does not fail open (owner ruling Q1, 2026-11-06). The audit row
   * describes what was erased without repeating it: no name, only whether a
   * legal name existed, how many recipients there were and which custom field
   * keys held a value (owner ruling Q2).
   *
   * **And the operator's reasons (issue #843).** The block and the rejection
   * reason are set to `null`; the status, `blockedAt` and `rejectedAt` stay.
   * The audit row records only whether each reason existed.
   *
   * Answers `null`, and writes nothing, only where the cascade does not apply:
   * an org-less account, an organisation that is not personal, and one that
   * still has a live member.
   */
  async anonymizeIfOrphaned(customerAccountId: string): Promise<Organization | null> {
    const account = await this.#accounts().read.findById(customerAccountId);
    if (!account?.organizationId) return null;

    const em = this.emFactory();
    const org = await em.findOne(Organization, { id: account.organizationId });
    if (!org || !org.isPersonal) return null;

    // Any surviving (non-deleted) member keeps the organisation alive. For a
    // personal one this is empty once its single member has been soft-deleted
    // — which is all the sweep needs, so this does not wait on the account's
    // own scrub.
    const members = await this.#accounts().read.listByOrganization(org.id, { activeOnly: true });
    if (members.length > 0) return null;

    if (isFullyScrubbed(org)) return org;

    // Issue #2039 (`specs/193-admin-form-extensions/` T134) — the write is the
    // erasure Command `organization.anonymized`, run on the bus under the
    // sweep's system scope: one entry, the null actor, names-only state.
    return this.#bus().run(makeAnonymizePersonalOrganizationCommand({ organizationId: org.id, erasure: this.anonymization }));
  }

  /**
   * Issue #923 — the ids of the personal organisations a scrub reached but did
   * not finish under the current rule ({@link incompletelyScrubbedRows}). The
   * retention sweep runs each one's anonymised member through the cascade
   * again, and {@link anonymizeIfOrphaned} — whose {@link isFullyScrubbed}
   * stays the in-transaction re-check — writes what is missing.
   *
   * Reads only this module's table and writes nothing. `Organization` is a
   * `@GlobalEntity()`, and the caller is the sweep, inside the system scope its
   * tick already opens.
   */
  async listIncompletelyScrubbed(): Promise<string[]> {
    const rows = incompletelyScrubbedRows();
    // `em.execute`, not the connection's: it runs on the caller's transaction.
    const found = (await this.emFactory().execute(`select "id" ${rows.from} order by "id"`, [
      ...rows.params,
    ])) as Array<{ id: string }>;
    return found.map((row) => row.id);
  }

  /**
   * Whether {@link listIncompletelyScrubbed} would list anything — yes or no.
   * The retention sweep's tick asks this outside any scope (issues #857,
   * #923), over the list's own row source, so the question cannot drift from
   * the list.
   */
  async hasIncompletelyScrubbed(): Promise<boolean> {
    return anyRowExists(this.emFactory(), [incompletelyScrubbedRows()]);
  }

  /**
   * Guard (issue #1407): a personal organization is permanently tied to the
   * person it was provisioned for (owner decision), so no **other** customer
   * may join it — not even after that person is deleted or anonymized. The
   * owner moving back into their own is allowed.
   *
   * The owner is the account link (`personalAccountId`). A legacy personal
   * organization with no link is refused while an active member other than
   * this account stands in it. A company organization, and an id that names
   * no organization, resolve: existence is the caller's check.
   *
   * Published as `PersonalOrganizationPort.assertMembershipAllowed`; the
   * operator's assign (`customers`) and the membership move
   * (`customer_accounts`) call it before they write. Issue #2146 — also as
   * `PersonalOrganizationProvisionApi.assertMembershipAllowedWithin`, on the
   * caller's transaction: the account creation and the member attach ask it
   * there. Inside a transaction a legacy organization's row is locked before
   * its members are counted, so two writes into it at once cannot both find it
   * empty; the member count, read through `customer_accounts`' port on another
   * connection, then sees what the lock holder committed. An owned
   * organization needs no lock: its owner never changes (#1407).
   */
  async assertMembershipAllowed(
    organizationId: string,
    customerAccountId: string,
    em = this.emFactory(),
  ): Promise<void> {
    if (!isUuidShape(organizationId)) return;
    const org = await em.findOne(Organization, { id: organizationId });
    if (!org?.isPersonal) return; // company orgs are multi-member
    const owner = org.personalAccountId ?? null;
    if (owner === customerAccountId) return;
    if (owner === null) {
      if (em.isInTransaction()) {
        await em.execute('select 1 from "organizations" where "id" = ? for update', [organizationId]);
      }
      const members = await this.#accounts().read.listByOrganization(organizationId, {
        activeOnly: true,
      });
      if (members.every((member) => member.id === customerAccountId)) return;
    }
    // Issue #629 (#86) — the organization refuses a well-formed request: a
    // code of its own, the token naming the action.
    throw new HttpError(
      422,
      ERROR_CODES.ORGANIZATION_PERSONAL,
      'A personal (individual) organization belongs to its own customer; another customer cannot be moved into it.',
      { code: 'assign_member', organizationId: org.id, organizationName: org.name },
    );
  }

  /**
   * Issue #2147 — whether `organizationId` is the personal organization that
   * records `customerAccountId` as its owner (`personalAccountId`). A legacy
   * personal organization with no link has no owner, so it answers `false`
   * even for its only member: {@link assertMembershipAllowed} lets that
   * member in, but letting in is not owning.
   *
   * Published as `PersonalOrganizationPort.isOwnPersonalOrganization`; the
   * membership move (`customer_accounts`) asks it before it gives the
   * owner's *Administrator* by default. Reads only.
   */
  async isOwnPersonalOrganization(
    organizationId: string,
    customerAccountId: string,
    em = this.emFactory(),
  ): Promise<boolean> {
    if (!isUuidShape(organizationId)) return false;
    const org = await em.findOne(Organization, { id: organizationId });
    if (!org?.isPersonal) return false;
    const owner = org.personalAccountId ?? null;
    return owner !== null && owner === customerAccountId;
  }

  #accounts(): PersonalOrganizationAccountPorts {
    return this.accounts;
  }
}
