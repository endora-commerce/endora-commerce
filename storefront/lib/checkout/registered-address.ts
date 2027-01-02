import { isCompanyOrganization } from '../account/organization-area';
import { mayManageOrganizationAddresses } from '../account/organization-addresses';
import type { CurrentOrganization, MeResult } from '../api/account';
import type { AddressPayload, AddressSummary } from '../api/organization';
import { memberSession } from '../commerce-permissions';

/** The longest recipient the address book takes. */
const RECIPIENT_MAX = 160;

/** A company's registered address, as a billing address of its address book. */
export type RegisteredBillingAddress = Required<Pick<AddressPayload, 'recipientName' | 'street' | 'city' | 'postalCode' | 'country'>>;

/** The company's registered address; `null` for a person, and where a part of it is missing. */
export function registeredBillingAddress(organization: CurrentOrganization | null | undefined): RegisteredBillingAddress | null {
  if (!organization || !isCompanyOrganization(organization)) return null;
  const registered = organization.registeredAddress;
  const address = {
    recipientName: (organization.legalName || organization.name).trim().slice(0, RECIPIENT_MAX),
    street: registered?.street?.trim() ?? '',
    city: registered?.city?.trim() ?? '',
    postalCode: registered?.postalCode?.trim() ?? '',
    country: registered?.country?.trim() ?? '',
  };
  return Object.values(address).every(Boolean) ? address : null;
}

const plain = (value: string): string => value.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en');

/** The saved billing address at the same place, whoever its recipient is. */
export function savedAtSamePlace(addresses: readonly AddressSummary[], address: RegisteredBillingAddress): AddressSummary | undefined {
  return addresses.find(
    (saved) => saved.kind === 'billing'
      && (['street', 'postalCode', 'city', 'country'] as const).every((part) => plain(saved[part]) === plain(address[part])),
  );
}

/**
 * Issue #3822 — the registered address as the checkout offers it: to a member who may add addresses,
 * as choosing it saves it, and only while the address book does not hold it.
 */
export function offeredRegisteredAddress(
  me: MeResult | null,
  addresses: readonly AddressSummary[],
  countries: readonly { readonly code: string }[],
): RegisteredBillingAddress | null {
  const address = registeredBillingAddress(me?.organization);
  if (!address || !mayManageOrganizationAddresses(memberSession(me))) return null;
  if (!countries.some((country) => country.code === address.country)) return null;
  return savedAtSamePlace(addresses, address) ? null : address;
}
