import type {
  CustomerAccountReadPort,
  CustomerAccountRecord,
  OrganizationPermissionPort,
  PaidOrderRecipientsPort,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';

const VIEW_PAID_ORDERS = 'related_payers.view_paid_orders';

export interface PaidOrderRecipientsDeps {
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'listByOrganization'>;
  readonly permissions: Pick<OrganizationPermissionPort, 'rolesHolding'>;
}

/**
 * The payer's people who hear of the orders it pays for (FR-074): its active members whose role
 * holds *View orders we pay for*. The caller has the payer's Organization in reach.
 */
export async function paidOrderRecipients(
  deps: PaidOrderRecipientsDeps,
  payerOrganizationId: string,
): Promise<CustomerAccountRecord[]> {
  const [members, roles] = await Promise.all([
    deps.customerAccounts.listByOrganization(payerOrganizationId, { activeOnly: true }),
    deps.permissions.rolesHolding(payerOrganizationId, VIEW_PAID_ORDERS),
  ]);
  return members.filter(
    (m) => roles.includes(m.organizationRoleId) && m.blockedAt === null && m.anonymizedAt === null && m.email !== '',
  );
}

/** `paidOrderRecipientsPort` (issue #3387) — the same people, for another module's message about a paid order. */
export class PaidOrderRecipientsService implements PaidOrderRecipientsPort {
  constructor(private readonly deps: PaidOrderRecipientsDeps) {}

  async recipientsOf(payerOrganizationId: string): Promise<ReadonlyArray<{ customerAccountId: string; email: string }>> {
    const people = await withSystemScope("related_payers: a payer's people who see the orders it pays for", () =>
      paidOrderRecipients(this.deps, payerOrganizationId),
    );
    return people.map((m) => ({ customerAccountId: m.id, email: m.email }));
  }

  orderPagePath(orderId: string): string {
    return `/paid-orders/${encodeURIComponent(orderId)}`;
  }
}
