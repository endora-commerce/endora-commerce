/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * Listed in ascending timestamp, which is the order of this module's own
 * migrations and of nothing else (feature 081): a manifest `dependencies` array
 * is the only thing ordering this block against another module's.
 *
 * The **named** exports stay beside the array, and the asymmetry with
 * `./backend` — which publishes an array and no named class (D-168) — is
 * deliberate. `db/migrations-registry.generated.ts` imports each class by name
 * from this specifier, and a migration class name is contract in a way an entity
 * class name is not: `mikro_orm_migrations` persists it, so it is a string every
 * already-migrated database holds.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom is
 * a query against a table nobody created.
 */

import { Migration20260611T140404CustomersCustomerAddressesInit } from './20260611T140404_customers_customer_addresses_init.js';
import { Migration20261105T180317CustomersAddressBookRetirement } from './20261105T180317_customers_address_book_retirement.js';
import { Migration20261227T163343CustomersDropCustomerAddresses } from './20261227T163343_customers_drop_customer_addresses.js';

export const migrations = [
  Migration20260611T140404CustomersCustomerAddressesInit,
  Migration20261105T180317CustomersAddressBookRetirement,
  Migration20261227T163343CustomersDropCustomerAddresses,
];

export {
  Migration20260611T140404CustomersCustomerAddressesInit,
  Migration20261105T180317CustomersAddressBookRetirement,
  Migration20261227T163343CustomersDropCustomerAddresses,
};
