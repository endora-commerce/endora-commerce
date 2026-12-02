import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountLifecycleWritePort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type OrganizationDetailsPort,
  type OrganizationRoleReadPort,
  type PersonalOrganizationPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CustomerAuthorityService } from './customer-authority-service.js';
import type { ModerationActor } from './customer-moderation-service.js';
import { OrganizationDepletionGuard } from './organization-depletion-guard.js';

/**
 * CustomerOrgAssignmentService — assign a Customer to an Organization, or
 * detach one from the company it belongs to (feature 040, US5 / FR-026). Both
 * actions are authority-checked and audited; detaching the last usable org
 * admin is refused (depletion guard, mirroring moderation).
 *
 * **D-178 redefined the second action.** `unassign` wrote
 * `organization_id = NULL` and produced an account with no tenant: it could not
 * place an order, submit an RFQ or read an address, it shared one filter bucket
 * with every other tenant-less account, and nothing ever gave it an
 * organisation back. The operator's intent — *this person no longer belongs to
 * that company* — is served exactly by moving them to their own single-member
 * personal organisation, which is what the operation does now, and what the
 * platform would have given them had they registered on their own.
 *
 * **Feature 075, Phase C — neither row is this module's.** The membership
 * column belongs to `customer_accounts` and the organisation it points at
 * belongs to `organizations`; both are reached through their published ports
 * now, and the audit row goes with the write. The authority checks and the
 * depletion guard stay here, because they are this module's policy.
 */
export class CustomerOrgAssignmentService {
  /** `specs/170-organization-roles/` WP-03 — the last-administrator question, by role (T063). */
  private readonly depletion: OrganizationDepletionGuard;

  constructor(
    private readonly accounts: CustomerAccountReadPort,
    private readonly accountWrites: Pick<CustomerAccountLifecycleWritePort, 'setOrganization' | 'detachToPersonalOrganization'>,
    private readonly organizations: OrganizationDetailsPort,
    private readonly authority: CustomerAuthorityService,
    /**
     * D-178 — where a detached member goes; issue #1407 — whether an assigned
     * one may join a personal organization.
     */
    private readonly personalOrganizations: PersonalOrganizationPort,
    /**
     * `specs/170-organization-roles/` WP-02b — the predefined role an account
     * holds in the company it is assigned to.
     */
    private readonly organizationRoles: Pick<OrganizationRoleReadPort, 'predefinedRoleId'>,
    /**
     * `specs/186-aggregate-ports/` (issue #1822) — the group assignment is the
     * aggregate port's `customer_account.group_assigned` Command. The two
     * Organization moves above stay on the lifecycle port until
     * `specs/191-membership-join-requests/` replaces them.
     */
    private readonly commands: Pick<CustomerAccountCommandPort, 'setCustomerGroup'>,
  ) {
    this.depletion = new OrganizationDepletionGuard({ accounts, organizations, organizationRoles });
  }

  async assign(
    customerAccountId: string,
    organizationId: string,
    actor: ModerationActor,
  ): Promise<CustomerAccountRecord> {
    const customer = await this.loadActive(customerAccountId);

    // Actor must be able to manage the customer in its CURRENT state and in
    // the TARGET organization.
    await this.assertAuthorized(actor, customer.organizationId);
    await this.assertAuthorized(actor, organizationId);

    const org = await this.organizations.findById(organizationId);
    if (!org) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
    }
    // Issue #1407 — a personal organization belongs to the person it was made
    // for; `organizations` refuses anyone else (`422 ORGANIZATION_PERSONAL`).
    // The body takes any id, so the picker hiding personal ones is not a guard.
    await this.personalOrganizations.assertMembershipAllowed(organizationId, customer.id);

    return this.accountWrites.setOrganization(customer.id, organizationId, {
      actorAdminUserId: actor.adminUserId,
      organizationRoleId: await this.roleInTarget(customer, organizationId),
    });
  }

  /**
   * The role the account holds in the Organization it is assigned to
   * (`specs/170-organization-roles/` owner ruling PR-11, research R-34): the
   * target's *Administrator* when it administers the **company** it comes from,
   * else the target's *Member* — a custom role does not travel. Written with
   * the Organization, because the composite foreign key refuses the old one.
   *
   * An account coming from its own **personal** Organization lands on *Member*,
   * whatever it holds there: it administers that Organization by construction
   * (owner ruling PR-3), not by anybody's decision. That is the outcome before
   * `specs/170-organization-roles/`, kept.
   */
  private async roleInTarget(customer: CustomerAccountRecord, organizationId: string): Promise<string> {
    const source = await this.organizations.findById(customer.organizationId);
    const administersCompany =
      source !== null &&
      !source.isPersonal &&
      customer.organizationRoleId ===
        (await this.organizationRoles.predefinedRoleId(customer.organizationId, 'administrator'));
    return this.organizationRoles.predefinedRoleId(organizationId, administersCompany ? 'administrator' : 'member');
  }

  /**
   * Detach the customer from the company they belong to, moving them to their
   * own personal organisation (D-178).
   *
   * The destination is resolved before the depletion guard runs, so the refusal
   * an operator sees is still the depletion one and not a provisioning failure
   * underneath it. It is idempotent: a customer already in their own personal
   * organisation is returned unchanged, and no audit row is written for a move
   * that did not happen.
   */
  async unassign(
    customerAccountId: string,
    actor: ModerationActor,
  ): Promise<CustomerAccountRecord> {
    const customer = await this.loadActive(customerAccountId);
    await this.assertAuthorized(actor, customer.organizationId);

    const personal = await this.personalOrganizations.provisionPersonalOrganization(customer.id);
    if (customer.organizationId === personal.id) return customer; // already their own

    // Refuse to strand a company Organization without an administrator.
    if (await this.depletion.wouldLeaveWithoutAdministrator(customer)) {
      throw new HttpError(
        409,
        ERROR_CODES.ORG_OWNER_DEPLETION,
        'Cannot unassign the last organization administrator.',
      );
    }

    // The individual administers their own personal Organization (owner
    // ruling PR-3); its Administrator role comes with the provisioning answer.
    return this.accountWrites.detachToPersonalOrganization(customer.id, personal.id, {
      actorAdminUserId: actor.adminUserId,
      organizationRoleId: personal.administratorRoleId,
    });
  }

  /** Sets (or clears) the customer's direct customer-group (feature 040, US6). */
  async setCustomerGroup(
    customerAccountId: string,
    customerGroupId: string | null,
    actor: ModerationActor,
  ): Promise<CustomerAccountRecord> {
    const customer = await this.loadActive(customerAccountId);
    await this.assertAuthorized(actor, customer.organizationId);

    return this.commands.setCustomerGroup(customer.id, { customerGroupId });
  }

  private async loadActive(id: string): Promise<CustomerAccountRecord> {
    const customer = await this.accounts.findById(id, { activeOnly: true });
    if (!customer) {
      throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
    }
    return customer;
  }

  private async assertAuthorized(
    actor: ModerationActor,
    organizationId: string,
  ): Promise<void> {
    const allowed = await this.authority.canManageCustomer({
      isPlatformAdmin: actor.isPlatformAdmin,
      adminUserId: actor.adminUserId,
      customerOrganizationId: organizationId,
    });
    if (!allowed) {
      throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'Not allowed for this organization.');
    }
  }
}
