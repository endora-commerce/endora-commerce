import {
  ERROR_CODES,
  MEMBERSHIP_CHANGE_SOURCES,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type MembershipPort,
  type OrganizationDetailsPort,
  type OrganizationRoleReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CustomerAuthorityService } from './customer-authority-service.js';
import type { ModerationActor } from './customer-moderation-service.js';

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
 * belongs to `organizations`; both are reached through their published ports.
 * Since `specs/191-membership-join-requests/` (#1831) both moves are
 * `membershipPort`'s one audited Command, `customer_account.organization.change`
 * with `source: 'operator'`, which also refuses moving a company's last
 * administrator (`409 ORG_OWNER_DEPLETION`, research R-5) — for *assign* too,
 * which never checked it — and refuses assigning anyone to another customer's
 * personal Organization (issue #1407, `422 ORGANIZATION_PERSONAL`). The
 * authority checks and the role rule stay here,
 * because they are this module's policy.
 */
export class CustomerOrgAssignmentService {
  constructor(
    private readonly accounts: CustomerAccountReadPort,
    /** `customer_accounts`' membership move (`specs/191-membership-join-requests/` T027). */
    private readonly membership: Pick<MembershipPort, 'changeOrganization' | 'detachToPersonal'>,
    private readonly organizations: OrganizationDetailsPort,
    private readonly authority: CustomerAuthorityService,
    /**
     * `specs/170-organization-roles/` WP-02b — the predefined role an account
     * holds in the company it is assigned to.
     */
    private readonly organizationRoles: Pick<OrganizationRoleReadPort, 'predefinedRoleId'>,
    /**
     * `specs/186-aggregate-ports/` (issue #1822) — the group assignment is the
     * aggregate port's `customer_account.group_assigned` Command.
     */
    private readonly commands: Pick<CustomerAccountCommandPort, 'setCustomerGroup'>,
  ) {}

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

    // Issue #2147 — a personal Organization takes only its owner (#1407), so
    // an assign into one is the owner coming back: no role is named, and the
    // membership Command gives it the role provisioning gave (Administrator).
    const organizationRoleId = org.isPersonal ? undefined : await this.roleInTarget(customer, organizationId);
    const moved = await this.membership.changeOrganization({
      customerAccountId: customer.id,
      organizationId,
      ...(organizationRoleId === undefined ? {} : { organizationRoleId }),
      source: MEMBERSHIP_CHANGE_SOURCES.operator,
    });
    return moved.customerAccount;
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
   * own personal organisation (D-178), provisioned if it has never existed —
   * `membershipPort.detachToPersonal`. A customer already in their own
   * personal organisation is answered unchanged, with no audit entry; the
   * last administrator of a company is refused by the Command
   * (`409 ORG_OWNER_DEPLETION`) under its holder lock.
   */
  async unassign(
    customerAccountId: string,
    actor: ModerationActor,
  ): Promise<CustomerAccountRecord> {
    const customer = await this.loadActive(customerAccountId);
    await this.assertAuthorized(actor, customer.organizationId);

    const moved = await this.membership.detachToPersonal({
      customerAccountId: customer.id,
      source: MEMBERSHIP_CHANGE_SOURCES.operator,
    });
    return moved.customerAccount;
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
