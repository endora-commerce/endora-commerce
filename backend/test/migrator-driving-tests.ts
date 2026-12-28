/**
 * The test files that drive the real migrator against a live database, named
 * one by one (issue #189).
 *
 * ## Why this class exists at all
 *
 * Every other integration test mutates *rows*, inside a transaction the fixture
 * rolls back, or inside a truncate the next file repeats. A test that calls
 * `orm.migrator.up()` or `.down()` mutates the **schema**, outside any
 * such fixture, and leaves it changed for whatever runs next.
 *
 * That was survivable while every invocation shared one already-migrated
 * database: a file that reverted a migration and failed to re-apply it broke
 * the files after it, and the next run's `migrator.up()` put the schema back.
 * Since per-invocation isolation the database is **the run's only copy**, so
 * there is nothing to put it back: the run database is cloned from the template
 * at the start and dropped at the end.
 *
 * The measurement, on the failure this ledger was written for:
 * `test/integration/catalog/attributes-migration-parity.test.ts` walked
 * `down()` past its own target and timed out, and
 * `pnpm --filter backend exec vitest run test/integration/catalog` reported
 * **21 files red**. Excluding that one file: 20 of 20 green. The other twenty
 * failed on `relation "sales_channels" does not exist` and a failed harness
 * truncate — twenty messages, each pointing at itself, for one cause in the
 * file nobody would read last.
 *
 * ## The rule
 *
 * A file in this list takes a database of its own: `setupMigratorTestDb()`
 * clones the same migrated template the invocation was cloned from (and
 * `deploymentDatabase()`, for a test of a deployment's overlay schema, clones
 * that deployment's own template, FR-039) — a file
 * copy, a fraction of a second — and drops it in teardown. However badly the
 * migration sequence in that file goes, it goes there. It also means such a
 * file no longer has to leave the schema migrated for its neighbours, which is
 * the `afterAll` that was doing the damage.
 *
 * Under `BACKEND_TEST_ISOLATION=shared` there is no template to clone, so the
 * seam falls back to the shared database and says so. That is the escape
 * hatch's cost and it is declared, not accidental: the shared path is the
 * pre-#189 behaviour in full, including this.
 *
 * `test/unit/harness/migrator-driving-ledger.test.ts` keeps this list honest in
 * both directions, and checks that every entry is actually using the seam — an
 * entry is a description of what a file does, never a permission to keep doing
 * it on the shared database.
 */

export interface MigratorDrivingTest {
  /** Path relative to `backend/`, exactly as vitest reports it. */
  readonly path: string;
  /** What the file drives the migrator for. */
  readonly reason: string;
}

export const MIGRATOR_DRIVING_TESTS: readonly MigratorDrivingTest[] = [
  {
    path: 'test/integration/payment_methods/surcharge-currency-migration.test.ts',
    reason:
      'Issue #2467 provisional upgrade proof: reverts the surcharge currency migration, seeds ' +
      'persisted legacy methods, and drives the registered migrator through successful backfill ' +
      'and transactional refusal without changing migration policy.',
  },
  {
    path: 'test/integration/customers/drop-customer-addresses-migration.test.ts',
    reason:
      'Spec 173 release 2 T-M1: reverts the customers drop of customer_addresses, seeds live, ' +
      'refused and soft-deleted rows, and drives the registered migrator through the refusal ' +
      '(schema, rows and pending state unchanged) and through the drop. The migration is the ' +
      'thing under test.',
  },
  {
    path: 'test/integration/catalog/attributes-migration-parity.test.ts',
    reason:
      'Feature 061 SC-001 parity: reverts the attributes-on-custom-fields migration, seeds ' +
      'legacy-shaped rows through raw SQL, re-applies it and asserts the reshape — then ' +
      'reverts again to assert down() restores the legacy shape. The migration itself is ' +
      'the thing under test, so there is no double to drive instead.',
  },
  {
    path: 'test/integration/tasks/migration.test.ts',
    reason:
      'Feature 165 upgrade proof: runs the tasks task_management migration down to the 163 ' +
      'schema, seeds 163-shaped Tasks (every status, single assignees), runs it up and asserts ' +
      'the statuses and assignees survive, then down again to assert the single assignee comes ' +
      'back. The migration is the thing under test.',
  },
  {
    path: 'test/integration/forms/migration.test.ts',
    reason:
      'Feature 170 T013: runs the forms init migration down — asserting the four tables are ' +
      'gone — and up again in place. Nothing references the forms tables, so the class is ' +
      'replayed directly rather than through migrator.down().',
  },
  {
    path: 'test/integration/product_reviews/migration.test.ts',
    reason:
      'Feature 215 T008: runs the product_reviews init migration down — asserting the four ' +
      'tables are gone — and up again in place. Nothing references them, so the class is ' +
      'replayed directly rather than through migrator.down().',
  },
  {
    path: 'test/integration/_lifecycle/overlay-tables.integration.test.ts',
    reason:
      'Feature 190 T090: reverts example\'s overlay_notes_fixture migration on the deployment\'s ' +
      'own clone (deploymentDatabase), so module:install has a pending overlay migration to ' +
      'apply, then walks install, status, both off-switches, both uninstalls, boot and migrate. ' +
      'The overlay module\'s lifecycle over its table is the thing under test.',
  },
  {
    path: 'test/integration/quote_requests/base-quote-chain-migration.test.ts',
    reason:
      'Spec 219 T006: reverts and re-applies the quote_requests base_quote_chain migration on ' +
      'committed rows, statement by statement on one connection while others commit resubmits ' +
      'and hold the table, to prove the backfill, the second pass, the lock timeout and down()\'s ' +
      'refusal. The migration is the thing under test.',
  },
  {
    path: 'test/integration/admin_actions/required-permissions-migration.test.ts',
    reason:
      'Issue #3451: reverts the admin_actions required_permissions migration, seeds module_actions ' +
      'rows in the single-code shape, re-applies it and asserts the list backfill and the palette ' +
      'filter, then reverts again to assert down() restores the single column. The migration is ' +
      'the thing under test.',
  },
];
