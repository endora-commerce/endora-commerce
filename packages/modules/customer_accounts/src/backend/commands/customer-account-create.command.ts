import { randomUUID } from 'node:crypto';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  CUSTOMER_ACCOUNT_CREATED_EVENT,
  ERROR_CODES,
  normalizeEmailAddress,
  type CustomerAccountCreateHookData,
  type CustomerAccountCreatePreparation,
  type CustomerAccountCreatedEventV1,
  type CustomerAccountOutbox,
  type CustomerAccountRecord,
} from '@endora-commerce/contracts';
import type { BuyerSelfServiceGrant, Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { hashPassword } from '@endora-commerce/platform/kernel';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { accountCreatedAuditState, withBuyerSelfServiceCaller } from '../services/customer-account-audit-state.js';

/**
 * `customer_account.create` (`specs/176-command-hooks-outbox/` FR-002, FR-004,
 * FR-005; `contracts/registration-command.md`).
 *
 * One implementation of an account's creation, run three ways: by
 * `CustomerAccountCommandPort.create` through `commandBus.run` (the admin
 * member create, the invitation accept), and as the **child** of a
 * registration through `ctx.run`, on that registration's transaction —
 * `organizations`' `organization.register`, and since issue #2023 this module's
 * own `customer_account.register_standalone` and `customer_account.register_social`
 * — so an Organization never commits without its administrator, nor an
 * administrator without the Organization.
 *
 * The password is hashed by {@link prepareCustomerAccountCreate}, before any
 * transaction opens: argon2 is slow by design, and a registration holding its
 * new Organization row while it hashed would hold a connection and a row lock
 * for it on an anonymous endpoint. The Command only writes.
 *
 * The e-mail is refused `409 EMAIL_ALREADY_REGISTERED` by the pre-check and, for
 * the race the pre-check cannot see, by the unique index at the flush. The
 * action, the object and the audit state are the ones the port's hand-written
 * entry recorded before, so an account's audit history is continuous: the names
 * of the fields it was created with, its role by id and whether its address was
 * confirmed (`specs/conventions/audit-state.md`, D-288). Since issue #2470 it
 * also names, as `changedCustomFields`, the keys of the custom fields the
 * account was created with — never their values, and only when there are any.
 *
 * Issue #2654 — the Command announces `customer_account.created.v1` itself, once
 * the transaction it belongs to has committed, so every way an account comes to
 * exist is announced exactly once and no caller has to.
 *
 * Issue #2146 — a personal Organization belongs to the customer it was created
 * for (#1407). The Command asks `organizations`' rule first, on its own `em`, so
 * however it is run — through the port, or from `prepareCreate(...).command`,
 * top-level or as a child — an account is never written into another customer's
 * personal Organization (`422 ORGANIZATION_PERSONAL`, token `assign_member`).
 * On a child's `em` the rule sees an Organization the parent wrote earlier in
 * the same transaction: the join request's personal Organization, provisioned
 * for this account's prepared id, passes; any other account is refused.
 */
export interface CustomerAccountCreateDeps {
  /** The published record of the account just written. */
  toRecord(account: CustomerAccount): CustomerAccountRecord;
  /** Issue #2146 — `organizations`' single-owner rule of a personal Organization, on the Command's `em`. */
  personalMembership: () => Pick<PersonalOrganizationProvisionApi, 'assertMembershipAllowedWithin'>;
  /** The hasher; the platform's argon2 unless a test supplies one. */
  hash?: (password: string) => Promise<string>;
  /**
   * The buyer-self-service grant of `customer_account.create`
   * (`specs/189-command-middleware/` D-296.14), which this module's
   * `registerModule` received from `ctx.buyerSelfServiceGrant`. The Command
   * carries it when it is set: `CustomerAccountCommandService.create` sets it
   * only after it checked its caller's grant (D-296.15), and the member
   * command port never does — its Command is a child that inherits its
   * parent's claim.
   */
  buyerSelfService?: BuyerSelfServiceGrant;
  /**
   * Issue #2250 — the module whose call grant `CustomerAccountCommandService.create`
   * checked, recorded in the entry's after-state as `buyerSelfServiceCaller`;
   * absent — an operator's create, a child Command — no key.
   */
  buyerSelfServiceCaller?: string;
}

export interface CustomerAccountCreatePrepared {
  /** The id every Command built from this preparation writes (191 R-10). */
  readonly customerAccountId: string;
  command(target: { organizationId: string; organizationRoleId: string }): Command<CustomerAccountRecord>;
}

/** Module-local options of a preparation; the published member port never passes them. */
export interface CustomerAccountCreatePrepareOptions {
  /**
   * Issue #2023 — `false` when nobody chose the password: the federated
   * sign-in's account is given a random one, and keeps `passwordSetAt` null
   * (issue #222). Absent, the password was typed by its holder or an operator.
   */
  readonly passwordChosen?: boolean;
}

/** Hashes the password now and returns the factory of the Command that writes the account. */
export async function prepareCustomerAccountCreate(
  input: CustomerAccountCreatePreparation,
  deps: CustomerAccountCreateDeps,
  options: CustomerAccountCreatePrepareOptions = {},
): Promise<CustomerAccountCreatePrepared> {
  const passwordHash = await (deps.hash ?? hashPassword)(input.password);
  // `specs/191-membership-join-requests/` R-10 — assigned now, so a caller
  // whose own row names the account (a join request) can write it before the
  // child Command runs. The prepared creation is run at most once.
  const customerAccountId = randomUUID();
  return {
    customerAccountId,
    command: (target) =>
      makeCreateCustomerAccountCommand(
        deps,
        { ...input, ...target, passwordHash, passwordChosen: options.passwordChosen !== false },
        customerAccountId,
      ),
  };
}

function makeCreateCustomerAccountCommand(
  deps: CustomerAccountCreateDeps,
  input: CustomerAccountCreatePreparation & {
    organizationId: string;
    organizationRoleId: string;
    passwordHash: string;
    passwordChosen: boolean;
  },
  customerAccountId: string,
): Command<CustomerAccountRecord> {
  // The names of the fields the account was created with, as its audit entry
  // records them; set by `run`, which the bus calls before the two below.
  let createdFields: readonly string[] = [];
  return {
    action: 'customer_account.create',
    objectType: 'customer_account',
    objectId: customerAccountId,
    // `specs/193-admin-form-extensions/` D-300.10 as amended by D-300.31 — a
    // buyer's own storefront write (the invitation acceptance, through
    // `CustomerAccountCommandPort.create`), so a deployment's field rule does
    // not refuse the invitee. Set per call, never by the Command type; the
    // manifest lists the action in `buyerSelfServiceActions`, and an
    // operator's create never passes it. `specs/189-command-middleware/`
    // D-296.14, D-296.15 — the claim is this module's grant, handed over by the
    // port once it checked the caller's grant.
    ...(deps.buyerSelfService ? { buyerSelfService: deps.buyerSelfService } : {}),
    // `specs/193-admin-form-extensions/` FR-110: hookable, both phases.
    hookData: (record): CustomerAccountCreateHookData => ({ customerAccount: record }),
    event: (record) => ({
      eventName: CUSTOMER_ACCOUNT_CREATED_EVENT,
      payload: {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        customerAccountId: record.id,
        organizationId: input.organizationId,
      } satisfies CustomerAccountCreatedEventV1,
    }),
    outboxData: (record): CustomerAccountOutbox => ({
      customerAccountId: record.id,
      organizationId: record.organizationId,
      changedFields: createdFields,
      changedCustomFields: [],
    }),
    run: async ({ em }) => {
      await deps.personalMembership().assertMembershipAllowedWithin(em, input.organizationId, customerAccountId);
      const email = normalizeEmailAddress(input.email);
      if (await em.findOne(CustomerAccount, { email })) throw emailTaken();
      const account = em.create(CustomerAccount, {
        id: customerAccountId,
        organizationId: input.organizationId,
        email,
        passwordHash: input.passwordHash,
        // Issue #222 — a password somebody supplied, so the account has one on
        // record from its first moment: the holder typed it at registration, or
        // an operator set it on the member surface and hands it over. Issue
        // #2023 — the federated sign-in's random one was chosen by nobody.
        passwordSetAt: input.passwordChosen ? new Date() : null,
        firstName: input.firstName,
        lastName: input.lastName,
        organizationRoleId: input.organizationRoleId,
        // Feature 175 (research R-5) — already validated by the caller through
        // custom_fields' value port; stored as given, never re-validated here.
        customFieldValues: input.customFieldValues ?? {},
        // Issue #652 (D-292) — the language captured from the creating request,
        // already resolved against its channel; `null` for the admin
        // direct-create. Part of the creation's own write, so it adds no entry.
        preferredLanguage: input.preferredLanguage ?? null,
        ...(input.emailVerified ? { emailVerifiedAt: new Date() } : {}),
      });
      try {
        await em.persist(account).flush();
      } catch (err) {
        // The unique index is the real arbiter; the pre-check above only buys a
        // better message for the common case. Two registrations racing on one
        // address must both answer 409 rather than one answering 500.
        if (err instanceof UniqueConstraintViolationException) throw emailTaken();
        throw err;
      }
      const after = accountCreatedAuditState(account);
      createdFields = after['changedFields'] as string[];
      // Issue #2470 (option A) — the keys of the custom fields the account was
      // created with, by name only and only when there are any, so a caller
      // needs no entry of its own to say which were set. The outbox keeps
      // `changedCustomFields: []`, as its contract states for a creation.
      const customFieldKeys = Object.keys(account.customFieldValues ?? {}).sort();
      if (customFieldKeys.length > 0) after['changedCustomFields'] = customFieldKeys;
      return { result: deps.toRecord(account), before: null, after: withBuyerSelfServiceCaller(after, deps.buyerSelfServiceCaller) };
    },
  };
}

function emailTaken(): HttpError {
  return new HttpError(409, ERROR_CODES.EMAIL_ALREADY_REGISTERED, 'An account with this email already exists.');
}
