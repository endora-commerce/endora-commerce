/**
 * The directories unit tests write into `backend/test` and delete again (issue #2839).
 *
 * They sit inside the tree because what they hold has to resolve like the real thing — a
 * ledger shard as a real shard, a scaffolded overlay or an installed package through the
 * backend's own `node_modules`. Other test files walk that same tree in parallel workers;
 * a walker that meets one of these directories either lists a file no `tsconfig` program
 * owns (the dot-prefixed ones are never matched by an `include` glob) or throws `ENOENT`
 * when the directory is deleted between its listing and its read.
 *
 * So the writers take their names from here and every walker of `backend/test` skips them
 * through {@link isTempFixtureDir} — by name, so a file that vanishes anywhere else in a
 * walk is still an error.
 */

/** `check-module-boundary.test.ts` — ledger shards written beside the test (`mkdtemp` prefix). */
export const LEDGER_SHARD_FIXTURE_PREFIX = 'ledger-shard-fixture-';

/** `cli-overlay-entities-scaffold.test.ts` — scaffolded overlay probes (`mkdtemp` prefix). */
export const OVERLAY_SCAFFOLD_PROBE_PREFIX = '.overlay-scaffold-probe-';

/** `test/helpers/acme-erp-instance.ts` and its peers — installed-package instance roots. */
export const INSTALLED_PACKAGE_INSTANCES_DIR = '.installed-package-instances';

/** Whether a directory entry named `name` is one of the temporary fixture directories above. */
export function isTempFixtureDir(name: string): boolean {
  return (
    name.startsWith(LEDGER_SHARD_FIXTURE_PREFIX) ||
    name.startsWith(OVERLAY_SCAFFOLD_PROBE_PREFIX) ||
    name === INSTALLED_PACKAGE_INSTANCES_DIR
  );
}
