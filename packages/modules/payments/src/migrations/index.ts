/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * Listed in ascending timestamp, which orders **this module's own** migrations
 * and nothing else (feature 081). Where the block sits relative to every other
 * module's is decided by the manifest `dependencies` graph.
 *
 * The **named** exports stay, and the asymmetry with `./backend` — which
 * publishes an array and no entity class by name (D-168) — is deliberate.
 * `db/migrations-registry.generated.ts` imports each class by name from this
 * specifier, and a migration class name is contract in a way an entity class
 * name is not: `mikro_orm_migrations` persists it, so it is a string every
 * already-migrated database holds.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom
 * is a query against a table nobody created.
 */

import { Migration20260925T115728PaymentsRefundedAmount } from './20260925T115728_payments_refunded_amount.js';
import { Migration20261114T001851PaymentsProcessColumns } from './20261114T001851_payments_process_columns.js';
import { Migration20261213T153842PaymentsRefundRecords } from './20261213T153842_payments_refund_records.js';
import { Migration20261226T104239PaymentsRefundRecordWithoutPayment } from './20261226T104239_payments_refund_record_without_payment.js';

export const migrations = [
  Migration20260925T115728PaymentsRefundedAmount,
  Migration20261114T001851PaymentsProcessColumns,
  Migration20261213T153842PaymentsRefundRecords,
  Migration20261226T104239PaymentsRefundRecordWithoutPayment,
];

export {
  Migration20260925T115728PaymentsRefundedAmount,
  Migration20261114T001851PaymentsProcessColumns,
  Migration20261213T153842PaymentsRefundRecords,
  Migration20261226T104239PaymentsRefundRecordWithoutPayment,
};
