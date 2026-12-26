import type { EntityManager } from '@mikro-orm/postgresql';
import {
  DictionaryReferenceError,
  ERROR_CODES,
  isCustomFieldValidationFailure,
  normalizeTaxId,
  type CustomFieldInputSurface,
  type CustomFieldValidationError,
  type CustomFieldValuePort,
  type OrganizationConvertedToCompanyEvent,
  type OrganizationTaxIdChangedEvent,
  type OrganizationTaxIdValidationResolvedEvent,
  type CustomerAccountMemberCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type DictionaryValidator,
  type OrganizationJoinRequestView,
  type RegisterOrganizationRequest,
  type RegistrationConflictInput,
  type TranslationLanguage,
  type TaxIdScope,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { OrganizationBuyerSelfServiceGrants } from '../buyer-self-service-grants.js';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import {
  makeRegisterOrganizationCommand,
  type RegisterOrganizationResult,
} from '../commands/register-organization.command.js';
import {
  makeRegistrationJoinRequestCommand,
  type JoinRequestSettings,
  type RegistrationJoinRequestDeps,
} from '../commands/join-request-create.command.js';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import type { Organization } from '../entities/organization.entity.js';
import type { RegistryLookupSnapshot } from '../registry-lookup/company-registry-port.js';
import { registrationValidationRow } from '../registry-lookup/registration-snapshot.js';
import { assertWithinJoinRequestLimit, dailyWindowStart } from './join-request-daily-limit.js';
import type { RegistrationConflictDecision } from './registration-conflict-policy.js';
import { TaxIdLookupService, type TaxIdLookupResolution } from './tax-id-lookup-service.js';
import { assertTaxIdAcceptable, runOrganizationWrite, taxIdExistsRefusal } from './organization-write.js';

export interface OrganizationEvents extends Record<string, EventBase> {
  'organization.registered.v1': EventBase & { organizationId: string };
  'organization.verified.v1': EventBase & { organizationId: string; customerAccountId: string };
  /**
   * A moderation transition, dispatched once on commit. Issue #1620 added
   * `previousStatus` and `reason` — the operator's reason for `rejected` and
   * `blocked`, `null` otherwise. The reason is free text about the customer,
   * erased by anonymisation (#843): keep it out of any webhook payload.
   */
  'organization.status_changed.v1': EventBase & {
    organizationId: string;
    newStatus: string;
    previousStatus: string;
    reason: string | null;
    /**
     * `specs/186-aggregate-ports/` research R-16.4 — whether the customer is
     * told: `true` for an approval and, unless the operator or the port caller
     * chose otherwise, a rejection; `false` for block and unblock. This
     * module's own subscriber sends the notice by it, after the commit.
     */
    notifyCustomer: boolean;
  };
  /**
   * `specs/177-tax-id-scope/` FR-039 — a personal organization became a company
   * (`organization.convert_to_company`), dispatched once on commit. No
   * subscriber in core; for overlays and connectors (research R-12).
   */
  'organization.converted_to_company.v1': EventBase & OrganizationConvertedToCompanyEvent;
  /**
   * Issue #1040 — a company organization's tax ID was corrected
   * (`organization.tax_id.change`), dispatched once on commit and never for a
   * same-value no-op. Carries no tax ID. No subscriber in core.
   */
  'organization.tax_id_changed.v1': EventBase & OrganizationTaxIdChangedEvent;
  /**
   * `specs/188-policy-points/` FR-036 — a pending Organization's `deferred`
   * registry lookup resolved; the moderation policy is evaluated again.
   */
  'organization.tax_id_validation.resolved.v1': EventBase & OrganizationTaxIdValidationResolvedEvent;
  /**
   * A CustomerAccount belonging to an Organization was created (self-service
   * registration, admin direct-create, or invitation accept). Consumed by the
   * shopping_lists module to provision the customer's default list eagerly.
   */
  'customer_account.created.v1': EventBase & {
    customerAccountId: string;
    organizationId: string;
  };
}
export type OrganizationEventBus = EventBus<OrganizationEvents>;

/**
 * Emit `customer_account.created.v1` for a newly-created org-attached customer.
 * Shared by every creation chokepoint so provisioning side effects (e.g. the
 * default shopping list) happen consistently regardless of entry path.
 */
export function emitCustomerAccountCreated(
  events: OrganizationEventBus,
  customerAccountId: string,
  organizationId: string,
): void {
  events.emit('customer_account.created.v1', {
    eventId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    customerAccountId,
    organizationId,
  });
}

/**
 * What a registration did (`specs/191-membership-join-requests/` R-16): it
 * created the company; or — the policy at `join_request` — it created the
 * registrant's account and a request to join the company that holds the tax ID;
 * or it wrote nothing, because the tax ID belongs to a company the registrant
 * cannot ask to join. The route answers all three with one reply and tells the
 * registrant which by e-mail, so none of them is a refusal here.
 */
export type RegistrationResult =
  | ({ readonly outcome: 'organization_registered' } & RegisterOrganizationResult)
  | {
      readonly outcome: 'join_request_sent';
      readonly customerAccount: CustomerAccountRecord;
      /** Raw, for the confirmation e-mail; shown once, never stored or audited. */
      readonly verificationToken: string;
      readonly joinRequest: OrganizationJoinRequestView;
    }
  | {
      readonly outcome: 'tax_id_registered';
      /** The address the registrant submitted, which the outcome e-mail goes to. */
      readonly email: string;
      /** The company name as typed. */
      readonly requestedName: string;
      /** The tax ID in its stored, canonical form. */
      readonly taxId: string;
    };

/**
 * The refusals of a taken tax ID that the registration turns into the
 * `tax_id_registered` outcome: the pre-check's and the Command's
 * `ORGANIZATION_TAX_ID_EXISTS`, a company at its daily limit of join requests,
 * and a company that changed while the join request was being written.
 */
const TAX_ID_DEPENDENT_REFUSALS: ReadonlySet<string> = new Set([
  ERROR_CODES.ORGANIZATION_TAX_ID_EXISTS,
  ERROR_CODES.ORGANIZATION_JOIN_REQUEST_LIMIT,
  ERROR_CODES.REGISTRATION_CONFLICT_CHANGED,
]);

function isTaxIdDependentRefusal(err: unknown): boolean {
  return err instanceof HttpError && TAX_ID_DEPENDENT_REFUSALS.has(err.code);
}

/**
 * `specs/191-membership-join-requests/` WP-3 — what the join path needs.
 * Optional: a composition without it refuses an existing tax ID as before.
 */
export interface RegistrationJoinRequests {
  /** Asks the policy point `organizations.registrationConflict` (research R-9). Never throws a policy failure: that is `refuse`. */
  decide(input: RegistrationConflictInput): Promise<RegistrationConflictDecision>;
  /** The installation's tax-ID scope, for the point's input. */
  taxIdScope(): Promise<TaxIdScope>;
  settings(): Promise<JoinRequestSettings>;
  /**
   * Research R-26 — whether the channel lets a person register without a
   * company: `customers.allow_registration_without_organization`, read by
   * code, `false` when it cannot be read (fail closed).
   */
  allowsPrivateRegistration(salesChannelId: string | null): Promise<boolean>;
  provisionCommand: RegistrationJoinRequestDeps['provisionCommand'];
}
export interface RegistrationAccountPorts {
  /**
   * `customer_accounts`' published read (feature 075, Phase C) — the fast
   * e-mail pre-check, before the password is hashed.
   */
  read: Pick<CustomerAccountReadPort, 'findByEmail'>;
  /**
   * `customer_accounts`' account creation as a Command factory
   * (`specs/176-command-hooks-outbox/` FR-002): the first user of a new
   * Organization is a row in *that* module's table, written by its
   * `customer_account.create` as a child of `organization.register`. The
   * plain password crosses and the owner hashes it.
   *
   * With `customer_accounts` off registration fails closed. That is right: an
   * Organization whose administrator could not be created is not a
   * registration, and the module is in any case non-deactivatable.
   */
  commands: Pick<CustomerAccountMemberCommandPort, 'prepareCreate'>;
}

/**
 * Feature 173 — what registration needs to persist the registry lookup a buyer
 * carried (research R-13): the switch, and the module's ticket store. Optional
 * so a composition without the lookup keeps working.
 */
export interface RegistrationRegistryLookup {
  /** `registry_lookup_enabled`, fail-closed. Off ⇒ every reference is ignored. */
  isEnabled(): Promise<boolean>;
  readTicket(lookupId: string): Promise<RegistryLookupSnapshot | null>;
  deleteTicket(lookupId: string): Promise<void>;
  logger?: { info(obj: object, msg: string): void };
}

/**
 * Feature 175 — the one method of `custom_fields`' value port registration
 * uses. Optional: without it a registration carrying values is refused
 * `not_open_for_input` for every key (FR-027), one carrying none is unchanged.
 */
export type RegistrationCustomFieldValues = Pick<CustomFieldValuePort, 'validateForCustomerInput'>;

/** The buyer input surface this service owns (feature 175, research R-2). */
const REGISTRATION_SURFACE: CustomFieldInputSurface = 'organization.register';

/**
 * A refused registration value. `field`, `code` and `message` are the
 * feature-175 contract (`field` prefixed by its group); `path` and `issue`
 * repeat `field` and `message` in the envelope's own entry shape, the one every
 * other custom-field refusal carries.
 */
interface RegistrationValueRefusal {
  field: string;
  code: CustomFieldValidationError['code'];
  message: string;
  path: string;
  issue: string;
}

export interface RegistrationServiceDeps {
  /** For the fast tax-ID pre-check, outside the Command. */
  emFactory: () => EntityManager;
  /** Runs `organization.register` (Principle XIII). */
  commandBus: Pick<CommandBus, 'run'>;
  events: OrganizationEventBus;
  accounts: RegistrationAccountPorts;
  /**
   * `specs/189-command-middleware/` D-296.14 — this module's grants of
   * `organization.register` and `organization.join_request.create`, which the
   * registration's Commands carry as their `buyerSelfService`.
   */
  buyerSelfServiceGrants: Pick<OrganizationBuyerSelfServiceGrants, 'register' | 'joinRequest'>;
  dictionaryValidator?: DictionaryValidator;
  channelMembership?: Pick<SalesChannelMembershipPort, 'bindToDefaultIfEmpty' | 'replaceChannelsForEntity'>;
  registryLookup?: RegistrationRegistryLookup;
  /** Feature 175 — validates the buyer's custom-field values before the Command. */
  customFieldValues?: RegistrationCustomFieldValues;
  /** `specs/191-membership-join-requests/` WP-3 — the conflict policy and the join path. */
  joinRequests?: RegistrationJoinRequests;
}

/**
 * Registration flow (T117, FR-040; `specs/176-command-hooks-outbox/` US1).
 *
 * Everything that does not write runs first, outside any transaction, so no
 * slow or remote dependency holds one open (FR-009): the country dictionary,
 * the fast e-mail pre-check, the custom-field validation of both groups, the
 * tax-ID pre-check, the registry ticket read and the hash itself (FR-005).
 * Then one `organization.register` Command writes the whole registration on
 * one transaction (FR-001), recorded by the Command Bus. The ticket is
 * deleted after the commit, best effort.
 *
 * One answer for every tax ID: every refusal that does not depend on the tax
 * ID — the country, the e-mail, both custom-field groups — is asked first, in
 * the same order whatever the tax ID matches. A tax ID that cannot be
 * registered or joined is not a refusal: it resolves to `tax_id_registered`,
 * which the route tells the registrant by e-mail.
 *
 * Uniqueness conflicts:
 *   `tax_id_registered` if the taxId is taken — the pre-check, the Command's
 *       own check, or either scope's constraint (FR-008).
 *   409 EMAIL_ALREADY_REGISTERED if the email is taken by another account —
 *       the pre-check, or the account Command's check and unique index.
 */
export class RegistrationService {
  constructor(private readonly deps: RegistrationServiceDeps) {}

  /**
   * @param context.salesChannelId the channel of the store the business
   *   registered on — the request's resolved channel. Feature 154 (owner
   *   decision D6): the new Organization gets exactly that channel, also on a
   *   store closed to anonymous visitors, where registering is how a business
   *   applies. `null` (no request channel) binds the system default.
   * @param context.language the request's response language — feature 175: a
   *   refused custom-field value is worded in it by `custom_fields`
   *   (`specs/conventions/module-i18n.md`, case 1). Absent, in English.
   * @param context.preferredLanguage issue #652 (D-292) — the language the
   *   first user's account records, already resolved against the request's
   *   channel. Absent, none.
   */
  async registerOrganization(
    req: RegisterOrganizationRequest,
    context: { salesChannelId: string | null; language?: TranslationLanguage; preferredLanguage?: string | null } = {
      salesChannelId: null,
    },
  ): Promise<RegistrationResult> {
    await this.validateCountry(req.organization.registeredAddress.country);

    // The refusals that do not depend on the tax ID come first, in one order
    // for every tax ID, so what the registrant is refused never says what the
    // tax ID matched: the e-mail pre-check (before the ~50 ms of argon2; the
    // account's unique index answers the race), then both custom-field groups
    // (feature 175, research R-5, FR-024) — the organization group too when
    // no company will be created from it.
    if (await this.deps.accounts.read.findByEmail(req.firstUser.email)) {
      throw new HttpError(409, ERROR_CODES.EMAIL_ALREADY_REGISTERED, 'An account with this email already exists.');
    }
    const customFieldValues = await this.validateCustomFieldGroups(req, context.language);
    // Issue #3292 — from the input alone, before the tax ID is looked up, so a wrong last digit is
    // the same 422 whether a company holds that number, several do, none does, or joining is off
    // (coordinator ruling on the review of #3335). A company whose stored number is wrong is joined
    // by an operator's invitation, or after the operator corrects the number.
    assertTaxIdAcceptable(
      { taxId: req.organization.taxId, country: req.organization.registeredAddress.country },
      'organization.taxId',
    );

    // `specs/177-tax-id-scope/` FR-024 — through the one tax-ID lookup, which
    // normalises the input; D-290 / OD-11 — stored, checked and echoed in the
    // canonical form. The Command checks the tax ID again on its transaction,
    // and the constraints answer the race.
    const taxId = normalizeTaxId(req.organization.taxId);
    const taken: RegistrationResult = {
      outcome: 'tax_id_registered',
      email: req.firstUser.email,
      requestedName: req.organization.name,
      taxId,
    };
    const existingByTaxId = await new TaxIdLookupService(this.deps.emFactory).resolveByTaxId(taxId, {
      em: this.deps.emFactory(),
    });
    // `specs/191-membership-join-requests/` research R-9 — a live match asks
    // the conflict policy; `refuse`, an ambiguous match and a composition
    // without join requests write nothing.
    if (existingByTaxId.kind !== 'none') {
      const target = await this.#conflictTarget(existingByTaxId, context.salesChannelId);
      if (target === null) return taken;
      try {
        return await this.#requestToJoin(req, taxId, target, customFieldValues.customer, context);
      } catch (err) {
        if (isTaxIdDependentRefusal(err)) return taken;
        throw err;
      }
    }

    // Feature 173 — the ticket is read before anything is written, so a slow or
    // failing Redis costs the registration nothing but this one read (FR-021).
    const ticket = await this.readRegistryTicket(req.registryLookupId);

    // Feature 173 — the validation row for the lookup this registration carried,
    // when the ticket was issued for the same normalised tax ID and country
    // (FR-020). Pure: the Command writes it.
    const lookupRow = ticket
      ? registrationValidationRow(ticket, {
          name: req.organization.name,
          // The stored form, so the validation row names the tax ID the organization holds.
          taxId,
          registeredAddress: req.organization.registeredAddress,
        })
      : null;
    if (ticket && !lookupRow) {
      this.deps.registryLookup?.logger?.info(
        {},
        'organizations: registry lookup reference ignored — issued for another tax ID',
      );
    }

    // FR-005 — the hash, before the transaction opens.
    const account = await this.deps.accounts.commands.prepareCreate({
      email: req.firstUser.email,
      password: req.firstUser.password,
      firstName: req.firstUser.firstName,
      lastName: req.firstUser.lastName,
      // Feature 175 — validated above; the account's owner stores it as given.
      customFieldValues: customFieldValues.customer,
      preferredLanguage: context.preferredLanguage ?? null,
    });

    let result: RegisterOrganizationResult;
    try {
      result = await runOrganizationWrite(
        this.deps.commandBus,
        makeRegisterOrganizationCommand(
          {
            events: this.deps.events,
            buyerSelfService: this.deps.buyerSelfServiceGrants.register,
            ...(this.deps.channelMembership ? { channelMembership: this.deps.channelMembership } : {}),
          },
          { request: req, taxId, salesChannelId: context.salesChannelId, customFieldValues, lookupRow, account },
        ),
        () => taxIdExistsRefusal(),
      );
    } catch (err) {
      // The tax ID was taken between the pre-check and the commit: told by
      // e-mail like any taken tax ID. Nothing was written.
      if (isTaxIdDependentRefusal(err)) return taken;
      throw err;
    }

    // After the commit, best effort: the ticket expires on its own anyway. A
    // refused registration never reaches this line, so its ticket stays usable
    // for the retry.
    if (lookupRow && req.registryLookupId) {
      await this.deps.registryLookup?.deleteTicket(req.registryLookupId).catch(() => undefined);
    }
    return { outcome: 'organization_registered', ...result };
  }

  /**
   * The policy's verdict on a live match (`contracts/registration-conflict-policy.md`
   * §5): the company a join request would be addressed to, or `null` — the
   * registration writes nothing and the registrant is told by e-mail. The
   * input names the target by id and status only; an ambiguous match is asked
   * too, and the owner's validation refuses it.
   */
  async #conflictTarget(
    resolution: Exclude<TaxIdLookupResolution, { kind: 'none' }>,
    salesChannelId: string | null,
  ): Promise<Organization | null> {
    const joins = this.deps.joinRequests;
    if (!joins) return null;
    const target = resolution.kind === 'one' ? resolution.organization : null;
    const decision = await joins.decide({
      salesChannelId,
      taxIdScope: await joins.taxIdScope(),
      match: resolution.kind,
      target: target ? { organizationId: target.id, isRoot: !target.parentId, status: target.status } : null,
    });
    if (decision !== 'join_request' || target === null) return null;
    return target;
  }

  /**
   * The join path (research R-10, FR-030, FR-043, FR-044). The e-mail and both
   * custom-field groups were checked before the tax ID was looked at — the
   * organization group's values are dropped with the company that is not
   * created. Then the target's daily limit, the channel's private-registration
   * gate and the hash, all before one `organization.join_request.create`
   * writes the account, its personal Organization, the request and the
   * confirmation token. The daily limit's and the Command's refusals reach the
   * caller, which tells them by e-mail. The registry ticket, if any, is left to
   * expire: no company is registered from it.
   */
  async #requestToJoin(
    req: RegisterOrganizationRequest,
    taxId: string,
    target: Organization,
    customerValues: Record<string, unknown>,
    context: { salesChannelId: string | null; language?: TranslationLanguage; preferredLanguage?: string | null },
  ): Promise<RegistrationResult> {
    const joins = this.deps.joinRequests!;
    const settings = await joins.settings();
    // R-15 — refused before anything is written; the Command counts again under the lock.
    const today = await this.deps.emFactory().count(OrganizationJoinRequest, {
      organizationId: target.id,
      createdAt: { $gte: dailyWindowStart(new Date(), settings.timeZone) },
    });
    assertWithinJoinRequestLimit(today, settings.dailyLimit);
    const personalStatus = (await joins.allowsPrivateRegistration(context.salesChannelId)) ? 'active' : 'pending_verification';
    const account = await this.deps.accounts.commands.prepareCreate({
      email: req.firstUser.email,
      password: req.firstUser.password,
      firstName: req.firstUser.firstName,
      lastName: req.firstUser.lastName,
      customFieldValues: customerValues,
      preferredLanguage: context.preferredLanguage ?? null,
    });
    const result = await this.deps.commandBus.run(
      makeRegistrationJoinRequestCommand(
        {
          events: this.deps.events,
          settings: async () => settings,
          provisionCommand: joins.provisionCommand,
          buyerSelfService: this.deps.buyerSelfServiceGrants.joinRequest,
        },
        {
          taxId,
          expectedOrganizationId: target.id,
          requestedName: req.organization.name,
          note: req.joinRequestNote ?? null,
          salesChannelId: context.salesChannelId,
          personalStatus,
          account,
          person: { email: req.firstUser.email, firstName: req.firstUser.firstName, lastName: req.firstUser.lastName },
          language: context.preferredLanguage ?? null,
        },
      ),
    );
    return {
      outcome: 'join_request_sent',
      customerAccount: result.customerAccount,
      verificationToken: result.verificationToken,
      joinRequest: result.view,
    };
  }

  /**
   * Feature 175 — the buyer's two groups, validated on the registration
   * surface: `organization` for the Organization, `firstUser` for its first
   * account. Every refusal of both is collected into **one** 422 whose entries
   * name the field under its group (`organization.<key>`, `firstUser.<key>`;
   * the group alone for `too_many_keys`), so a storefront can place each.
   */
  private async validateCustomFieldGroups(
    req: RegisterOrganizationRequest,
    language: TranslationLanguage | undefined,
  ): Promise<{ organization: Record<string, unknown>; customer: Record<string, unknown> }> {
    const groups = [
      { prefix: 'organization', entityType: 'organization', values: req.organization.customFieldValues },
      { prefix: 'firstUser', entityType: 'customer', values: req.firstUser.customFieldValues },
    ] as const;
    const refusals: RegistrationValueRefusal[] = [];
    const refuse = (field: string, code: RegistrationValueRefusal['code'], message: string): void => {
      refusals.push({ field, code, message, path: field, issue: message });
    };
    const bags: Array<Record<string, unknown>> = [];
    for (const group of groups) {
      if (!this.deps.customFieldValues) {
        // No value port composed: nothing is open, so every key is refused
        // (FR-027). The sentence names no key: a buyer reads it beside the field.
        for (const key of Object.keys(group.values ?? {})) {
          refuse(`${group.prefix}.${key}`, 'not_open_for_input', 'This field cannot be filled in here.');
        }
        bags.push({});
        continue;
      }
      try {
        bags.push(
          await this.deps.customFieldValues.validateForCustomerInput(
            group.entityType,
            group.values,
            REGISTRATION_SURFACE,
            language,
          ),
        );
      } catch (err) {
        // Structural, as on the admin path: the error class is `custom_fields`'.
        // Anything else — a disabled module included — is not a refusal.
        if (!isCustomFieldValidationFailure(err)) throw err;
        for (const entry of err.errors) {
          refuse(entry.code === 'too_many_keys' ? group.prefix : `${group.prefix}.${entry.field}`, entry.code, entry.message);
        }
        bags.push({});
      }
    }
    if (refusals.length > 0) {
      throw new HttpError(
        422,
        ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
        'One or more custom fields are invalid.',
        refusals,
      );
    }
    const bag = (prefix: 'organization' | 'firstUser') => bags[groups.findIndex((group) => group.prefix === prefix)] ?? {};
    return { organization: bag('organization'), customer: bag('firstUser') };
  }

  /** The ticket behind a reference, or `null`: switch off, unknown, expired, or Redis failing. */
  private async readRegistryTicket(lookupId: string | undefined): Promise<RegistryLookupSnapshot | null> {
    if (!lookupId || !this.deps.registryLookup) return null;
    try {
      if (!(await this.deps.registryLookup.isEnabled())) return null;
      return await this.deps.registryLookup.readTicket(lookupId);
    } catch (err) {
      this.deps.registryLookup.logger?.info(
        { err: err instanceof Error ? err.message : String(err) },
        'organizations: registry lookup ticket unreadable; registering without it',
      );
      return null;
    }
  }

  private async validateCountry(country: string): Promise<void> {
    if (!this.deps.dictionaryValidator) return;
    try {
      await this.deps.dictionaryValidator.validateCountryCode(country, 'create-or-change');
    } catch (err) {
      if (err instanceof DictionaryReferenceError) {
        throw new HttpError(
          409,
          err.code,
          err.code === 'DICTIONARY_ENTRY_INACTIVE'
            ? `Country code ${err.entryCode} is no longer available for organization registration.`
            : `Country code ${err.entryCode} is not recognised.`,
          [{ path: 'organization.registeredAddress.country', issue: err.code }],
        );
      }
      throw err;
    }
  }
}

// Polyfill for environments where crypto.randomUUID isn't on global (node < 19).
// Node 22+ has it, so this is a belt-and-braces fallback.
declare const crypto: { randomUUID: () => string };
