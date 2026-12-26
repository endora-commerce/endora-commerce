import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  ERROR_CODES,
  JOIN_REQUEST_NOTE_MAX,
  ORGANIZATION_JOIN_REQUEST_CREATED_EVENT,
  ORGANIZATION_JOIN_REQUEST_OPEN_STATES,
  isUuidShape,
  type CustomerAccountRecord,
  type OrganizationJoinRequestCreatedEvent,
  type PreparedCustomerAccountCreate,
} from '@endora-commerce/contracts';
import type { BuyerSelfServiceGrant, Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { randomUUID } from 'node:crypto';
import { EmailVerificationToken } from '../entities/email-verification-token.entity.js';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { Organization } from '../entities/organization.entity.js';
import { predefinedRoleIdOn } from '../services/organization-role-store.js';
import { newVerificationToken } from '../services/verification-token.js';
import type { OrganizationEventBus } from '../services/registration-service.js';
import { TaxIdLookupService } from '../services/tax-id-lookup-service.js';
import type { ProvisionPersonalOrganizationInput } from './provision-personal-organization.command.js';
import { EMAIL_VERIFICATION_TOKEN_TTL_HOURS } from './register-organization.command.js';
import { assertWithinJoinRequestLimit, dailyWindowStart } from '../services/join-request-daily-limit.js';
import { joinRequestAuditState } from '../services/organization-audit-state.js';
import {
  JOIN_REQUEST_OBJECT_TYPE,
  cleanText,
  joinRequestHookData,
  joinRequestNotApprovable,
  joinRequestOpen,
  joinRequestOutbox,
  outcomeOf,
  type JoinRequestOutcome,
} from './join-request-support.js';
import { captureRouting, type SubmitJoinRequestDeps } from './join-request-transitions.command.js';

/**
 * `organization.join_request.create` from the **port** (`specs/191-membership-join-requests/`
 * `contracts/join-requests.md` §1–2, research R-10, R-15): a server-side caller
 * asks for an existing account, which must be live, unblocked and in its own
 * personal Organization. On one transaction it locks the target's
 * Organization row `for update`, counts the target's requests of the store
 * day (`429 ORGANIZATION_JOIN_REQUEST_LIMIT`), refuses a second open request
 * (`409 ORGANIZATION_JOIN_REQUEST_OPEN`, also from the partial unique index)
 * and writes the request — `pending` and routed at once when the account's
 * e-mail is already confirmed, else `awaiting_email_confirmation`.
 *
 * The **registration** origin — the account and the personal Organization as
 * children, the confirmation token — is {@link makeRegistrationJoinRequestCommand}.
 */
export interface CreateJoinRequestDeps extends SubmitJoinRequestDeps {
  readonly settings: () => Promise<{ readonly expiryDays: number; readonly dailyLimit: number; readonly timeZone: string }>;
}

export interface CreateJoinRequestInput {
  readonly account: Pick<CustomerAccountRecord, 'id' | 'organizationId' | 'emailVerifiedAt' | 'blockedAt' | 'deletedAt' | 'preferredLanguage'>;
  readonly organizationId: string;
  readonly note?: string | null;
  readonly salesChannelId?: string | null;
  readonly now?: Date;
}

export function makeCreateJoinRequestCommand(deps: CreateJoinRequestDeps, input: CreateJoinRequestInput): Command<JoinRequestOutcome> & {
  readonly action: string;
} {
  const requestId = randomUUID();
  const note = cleanText(input.note, JOIN_REQUEST_NOTE_MAX);
  return {
    action: 'organization.join_request.create',
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: requestId,
    hookData: (outcome) => joinRequestHookData(outcome.view, outcome.salesChannelId),
    outboxData: (outcome) => joinRequestOutbox(outcome.view),
    event: (outcome) => {
      const payload: OrganizationJoinRequestCreatedEvent = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        requestId: outcome.view.id,
        organizationId: outcome.view.organizationId,
        customerAccountId: outcome.view.customerAccountId,
      };
      return { eventName: ORGANIZATION_JOIN_REQUEST_CREATED_EVENT, payload };
    },
    run: async ({ em }) => {
      const now = input.now ?? new Date();
      // 1. The target, locked: the limit count below cannot be overshot (R-15).
      if (!isUuidShape(input.organizationId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      const target = await em.findOne(Organization, { id: input.organizationId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (target === null || target.deletedAt || target.mergedIntoOrganizationId || target.isPersonal || !target.taxId) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }

      // 2. The account: live, unblocked, in its own personal Organization.
      const { account } = input;
      if (account.deletedAt || account.blockedAt) throw joinRequestNotApprovable('account_unavailable');
      const home = await em.findOne(Organization, { id: account.organizationId });
      if (home === null || !home.isPersonal || home.personalAccountId !== account.id) throw joinRequestNotApprovable('account_moved');

      // 3. One open request per account (FR-080), and the target's daily limit (FR-081).
      const open = await em.count(OrganizationJoinRequest, {
        customerAccountId: account.id,
        state: { $in: [...ORGANIZATION_JOIN_REQUEST_OPEN_STATES] },
      });
      if (open > 0) throw joinRequestOpen();
      const settings = await deps.settings();
      const today = await em.count(OrganizationJoinRequest, {
        organizationId: target.id,
        createdAt: { $gte: dailyWindowStart(now, settings.timeZone) },
      });
      assertWithinJoinRequestLimit(today, settings.dailyLimit);

      // 4. The request; routed at once when the address is already confirmed (R-11).
      const row = em.create(OrganizationJoinRequest, {
        id: requestId,
        organizationId: target.id,
        customerAccountId: account.id,
        origin: 'port',
        requestedTaxId: target.taxId,
        note,
        salesChannelId: input.salesChannelId ?? null,
        language: account.preferredLanguage ?? 'en',
        expiresAt: new Date(now.getTime() + settings.expiryDays * 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
      });
      if (account.emailVerifiedAt) {
        row.state = 'pending';
        await captureRouting(em, deps, row);
      }
      try {
        em.persist(row);
        await em.flush();
      } catch (error) {
        if (error instanceof UniqueConstraintViolationException) throw joinRequestOpen();
        throw error;
      }
      return {
        result: outcomeOf(row),
        before: null,
        after: {
          ...joinRequestAuditState(row),
          customerAccountId: account.id,
          changedFields: ['customerAccountId', 'organizationId', 'state', ...(note ? ['note'] : [])].sort(),
        },
      };
    },
  };
}

/** The join requests' settings both origins read (data-model §2). */
export interface JoinRequestSettings {
  readonly expiryDays: number;
  readonly dailyLimit: number;
  readonly timeZone: string;
}

export interface RegistrationJoinRequestDeps {
  /** Where `customer_account.created.v1` goes, as from every other creation path. */
  readonly events: OrganizationEventBus;
  readonly settings: () => Promise<JoinRequestSettings>;
  /** `organization.personal.provision`, run here as a child (`PersonalOrganizationService.provisionCommand`). */
  readonly provisionCommand: (input: ProvisionPersonalOrganizationInput) => Command<Organization>;
  /**
   * The buyer-self-service grant of `organization.join_request.create`
   * (`specs/189-command-middleware/` D-296.14), from this module's
   * `ctx.buyerSelfServiceGrant`. `RegistrationService` always passes it;
   * without it the Command claims nothing and is bound by the field rules,
   * which is how a test that cannot hold the composed module's grant runs it.
   */
  readonly buyerSelfService?: BuyerSelfServiceGrant;
}

export interface RegistrationJoinRequestInput {
  /** The normalised tax ID the registrant typed. */
  readonly taxId: string;
  /** The company the registration's pre-check resolved it to, and the policy was asked about. */
  readonly expectedOrganizationId: string;
  /** The company name the registrant typed: shown to the deciders, never matched (FR-031). */
  readonly requestedName: string;
  readonly note?: string | null;
  readonly salesChannelId: string | null;
  /** Research R-26 — `pending_verification` on a channel closed to private registration. */
  readonly personalStatus: 'active' | 'pending_verification';
  /** The account, its password already hashed and its id pre-assigned (T044). */
  readonly account: PreparedCustomerAccountCreate;
  readonly person: { readonly email: string; readonly firstName: string; readonly lastName: string };
  /** The registrant's language for the notices; `en` when none. */
  readonly language: string | null;
  readonly now?: Date;
}

export interface RegistrationJoinRequestResult extends JoinRequestOutcome {
  readonly customerAccount: CustomerAccountRecord;
  /** Raw, for the confirmation e-mail the route sends — never stored, audited or put in an outbox row. */
  readonly verificationToken: string;
}

function registrationConflictChanged(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.REGISTRATION_CONFLICT_CHANGED,
    'Something changed while you were registering. Please submit the form again.',
  );
}

/**
 * `organization.join_request.create` from the storefront **registration**
 * (research R-10, FR-030, FR-042): one transaction that
 *
 * 1. re-resolves the tax ID on this transaction — another company, or none,
 *    is `409 REGISTRATION_CONFLICT_CHANGED` (the pre-check is stale; the retry
 *    takes whichever branch is right now);
 * 2. locks the target `for update` and counts its requests of the store day
 *    (`429 ORGANIZATION_JOIN_REQUEST_LIMIT`, R-15);
 * 3. provisions the registrant's personal Organization for the pre-assigned
 *    account id, a child `organization.personal.provision` with the status the
 *    channel allows (R-26);
 * 4. runs the child `customer_account.create` into it as its Administrator;
 * 5. writes the request (`awaiting_email_confirmation`) and the confirmation token.
 *
 * Any refusal rolls all of it back. Hooks on `organization.register` do not
 * run: no company is created. A buyer's own storefront write
 * (`buyerSelfService`, listed in the manifest), as `organization.register` is.
 */
export function makeRegistrationJoinRequestCommand(
  deps: RegistrationJoinRequestDeps,
  input: RegistrationJoinRequestInput,
): Command<RegistrationJoinRequestResult> & { readonly action: string } {
  const requestId = randomUUID();
  const note = cleanText(input.note, JOIN_REQUEST_NOTE_MAX);
  const requestedName = cleanText(input.requestedName, 255);
  return {
    action: 'organization.join_request.create',
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: requestId,
    ...(deps.buyerSelfService ? { buyerSelfService: deps.buyerSelfService } : {}),
    hookData: (outcome) => joinRequestHookData(outcome.view, outcome.salesChannelId),
    outboxData: (outcome) => joinRequestOutbox(outcome.view),
    event: (outcome) => {
      const payload: OrganizationJoinRequestCreatedEvent = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        requestId: outcome.view.id,
        organizationId: outcome.view.organizationId,
        customerAccountId: outcome.view.customerAccountId,
      };
      return { eventName: ORGANIZATION_JOIN_REQUEST_CREATED_EVENT, payload };
    },
    run: async (ctx) => {
      const { em } = ctx;
      if (!ctx.run) throw new Error('organization.join_request.create runs its account as a child Command; run it on the bus.');
      const now = input.now ?? new Date();

      // 1. The target the pre-check found, still the one the tax ID names.
      const resolved = await new TaxIdLookupService(() => em).resolveByTaxId(input.taxId, { em });
      if (resolved.kind !== 'one' || resolved.organization.id !== input.expectedOrganizationId) throw registrationConflictChanged();

      // 2. Locked, so the count below cannot be overshot (R-15).
      const target = await em.findOne(Organization, { id: input.expectedOrganizationId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
      if (target === null || target.deletedAt || target.mergedIntoOrganizationId || target.taxId !== input.taxId) {
        throw registrationConflictChanged();
      }
      const settings = await deps.settings();
      const today = await em.count(OrganizationJoinRequest, {
        organizationId: target.id,
        createdAt: { $gte: dailyWindowStart(now, settings.timeZone) },
      });
      assertWithinJoinRequestLimit(today, settings.dailyLimit);

      // 3. The registrant's personal Organization, for the id the account will carry.
      const accountId = input.account.customerAccountId;
      const personal = await ctx.run(
        deps.provisionCommand({
          customerAccountId: accountId,
          email: input.person.email,
          firstName: input.person.firstName,
          lastName: input.person.lastName,
          salesChannelId: input.salesChannelId,
          status: input.personalStatus,
        }),
      );

      // 4. The account, its Administrator.
      const customerAccount = await ctx.run(
        input.account.command({
          organizationId: personal.id,
          organizationRoleId: await predefinedRoleIdOn(em, personal.id, 'administrator'),
        }),
      );

      // 5. The request and the confirmation token.
      const row = em.create(OrganizationJoinRequest, {
        id: requestId,
        organizationId: target.id,
        customerAccountId: customerAccount.id,
        origin: 'registration',
        requestedTaxId: input.taxId,
        requestedName,
        note,
        salesChannelId: input.salesChannelId,
        language: input.language ?? 'en',
        expiresAt: new Date(now.getTime() + settings.expiryDays * 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
      });
      const verification = newVerificationToken(customerAccount.email);
      em.create(EmailVerificationToken, {
        customerAccountId: customerAccount.id,
        tokenHash: verification.tokenHash,
        recipientProof: verification.recipientProof,
        expiresAt: new Date(now.getTime() + EMAIL_VERIFICATION_TOKEN_TTL_HOURS * 60 * 60 * 1_000),
      });
      try {
        em.persist(row);
        await em.flush();
      } catch (error) {
        if (error instanceof UniqueConstraintViolationException) throw joinRequestOpen();
        throw error;
      }

      // Into the bus's event scope, as from every other creation path.
      deps.events.emit('customer_account.created.v1', {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        customerAccountId: customerAccount.id,
        organizationId: personal.id,
      });

      return {
        result: { ...outcomeOf(row), customerAccount, verificationToken: verification.rawToken },
        before: null,
        after: {
          ...joinRequestAuditState(row),
          customerAccountId: customerAccount.id,
          changedFields: ['customerAccountId', 'organizationId', 'state', ...(note ? ['note'] : []), ...(requestedName ? ['requestedName'] : [])].sort(),
        },
      };
    },
  };
}
