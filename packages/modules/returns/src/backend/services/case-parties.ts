import type { CustomerAccountReadPort, OrganizationDetailsPort, ReturnCaseDetail } from '@endora-commerce/contracts';

export interface CasePartyReaders {
  customers: Pick<CustomerAccountReadPort, 'findByIds'>;
  organizations: Pick<OrganizationDetailsPort, 'findByIds'>;
}

export interface CaseParties {
  customer: NonNullable<ReturnCaseDetail['customer']> | null;
  organization: NonNullable<ReturnCaseDetail['organization']> | null;
}

/**
 * Who filed each case, and for which organization, named at read (issue #3791): one lookup of
 * each owner for every case given.
 *
 * `customer_accounts` answers within the reader's reach, so an account outside it stays
 * unnamed. So does an erased one, and with it a personal organization, which carries its
 * owner's name.
 */
export async function resolveCaseParties(
  readers: CasePartyReaders,
  cases: ReadonlyArray<{
    id: string;
    customerAccountId?: string | null;
    organizationId?: string | null;
    personalDataErasedAt?: Date | null;
  }>,
): Promise<Map<string, CaseParties>> {
  const present = (ids: ReadonlyArray<string | null | undefined>): string[] => [...new Set(ids.filter((id): id is string => id != null))];
  const customerIds = present(cases.map((rc) => (rc.personalDataErasedAt ? null : rc.customerAccountId)));
  const organizationIds = present(cases.map((rc) => rc.organizationId));
  const [customers, organizations] = await Promise.all([
    customerIds.length > 0 ? readers.customers.findByIds(customerIds) : [],
    organizationIds.length > 0 ? readers.organizations.findByIds(organizationIds) : [],
  ]);
  const customerById = new Map(customers.filter((c) => c.anonymizedAt == null).map((c) => [c.id, c]));
  const organizationById = new Map(organizations.map((o) => [o.id, o]));

  return new Map(
    cases.map((rc) => {
      const account = rc.customerAccountId && !rc.personalDataErasedAt ? customerById.get(rc.customerAccountId) : undefined;
      const customer = account ? { id: account.id, name: `${account.firstName} ${account.lastName}`.trim() || account.email } : null;
      const owner = rc.organizationId ? organizationById.get(rc.organizationId) : undefined;
      const organization =
        owner && (customer || !owner.isPersonal)
          ? { id: owner.id, name: owner.name, hasPage: owner.deletedAt == null || owner.mergedIntoOrganizationId != null }
          : null;
      return [rc.id, { customer, organization }];
    }),
  );
}
