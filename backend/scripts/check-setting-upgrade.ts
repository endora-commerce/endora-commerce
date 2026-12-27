/**
 * CI check — **a shop on the last release still starts on this tree** as far as
 * its settings are concerned (issue #3482).
 *
 * At every boot the platform reconciles the settings each module declares with
 * the rows the database holds, and it **throws** on a change it may not carry
 * out alone: a default that differs from the stored one and is not named in
 * `previousDefaultValues`, a changed value type, a setting or a group that moved
 * to another module. On a fresh database there is no stored row, so every test
 * and every new instance passes, and the shop that upgrades does not start. One
 * such change was found by hand, by booting a branch on an older database.
 *
 * ## The base is the release tag, not a recorded snapshot
 *
 * The declarations of the nearest `v*` tag reachable from `HEAD` are read out of
 * git and evaluated. A committed snapshot of the defaults would have to be
 * rewritten at every release, and one that was not rewritten goes on passing
 * while it compares with an older release — or, worse, is rewritten in the pull
 * request that breaks the upgrade. A tag has neither state: it is either there
 * or the run exits 2. The price is a full fetch, so the check runs in
 * `release:changeset`, the job that already has one for
 * `check:release-intent --since`.
 *
 * ## One release is enough for all of them
 *
 * A shop may skip releases. What this tree must accept is every default the last
 * release accepted, its own `previousDefaultValues` included, so an old name can
 * be dropped by no release and the guarantee carries from one to the next.
 *
 * ## What it cannot see
 *
 *   * **A migration that rewrites the settings row before the boot.** The rows
 *     are compared as declared, and migrations run before the reconcile, so
 *     such a pull request is safe and is refused here all the same. There is no
 *     flag past it. A changed default needs no migration: name the former value
 *     in `previousDefaultValues`. For a new type or a new owner, declare a new
 *     code and let the migration copy the value. No release has shipped a
 *     migration of the old row; the first change that has no other way teaches
 *     this check to read it, in the same pull request.
 *   * **A code that was removed in one release and comes back in a later one**
 *     with another default. The row stays in the database as an orphan, and the
 *     last release no longer says what it holds.
 *   * **Overlay modules and packages outside this repository.** The population is
 *     the generated manifest index, which is bare core (D-104).
 *
 * ## A vacuous pass is refused
 *
 * Exit 2 on a missing tag, on a registered module whose manifest is not there
 * (`vacuousModulePopulation`, applied to each tree's own index by
 * `lib/setting-upgrade.ts`), on a manifest that does not evaluate and on a tree
 * that declares no setting. A shorter list, in either tree, would compare clean.
 * So is a manifest of the release that imports a value from a package its tree
 * does not resolve by itself (`@endora-commerce/platform`, another module): it
 * would run today's code. An error nobody foresaw is exit 2 as well, never 1.
 *
 * Usage: `tsx scripts/check-setting-upgrade.ts [--root <dir>] [--base <ref>]`
 * Exit 0 = nothing the boot would refuse; 1 = a finding; 2 = it did not read.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveReleaseRef } from './lib/contract-surface.js';
import { reportReadSize } from './lib/read-size.js';
import {
  compareSettingSurfaces,
  materialiseRelease,
  readSettingSurface,
} from './lib/setting-upgrade.js';

const PREFIX = '[setting-upgrade]';

function refuse(reason: string): never {
  console.error(`${PREFIX} ${reason}; refusing to report a verdict it did not measure.`);
  process.exit(2);
}

function flag(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  if (at < 0) return undefined;
  const value = process.argv[at + 1];
  if (value === undefined || value.startsWith('--')) refuse(`\`${name}\` needs a value`);
  return value;
}

function main(): void {
  const root = flag('--root');
  const repoRoot = resolve(root ?? fileURLToPath(new URL('../../', import.meta.url)));
  const override = flag('--base');

  const head = readSettingSurface(repoRoot);
  if ('reason' in head) refuse(head.reason);

  const base = resolveReleaseRef(repoRoot, override, {
    flag: '--base',
    subject: 'the declared settings have',
  });
  if ('reason' in base) refuse(base.reason);
  const release = materialiseRelease(repoRoot, base.ref);
  if ('reason' in release) refuse(release.reason);
  let released: ReturnType<typeof readSettingSurface>;
  try {
    released = readSettingSurface(release.root);
  } finally {
    release.dispose();
  }
  if ('reason' in released) refuse(released.reason);

  const count = (surface: typeof head): number =>
    surface.manifests.reduce((total, manifest) => total + manifest.settings.length, 0);
  const findings = compareSettingSurfaces(released.manifests, head.manifests);

  reportReadSize({
    prefix: PREFIX,
    files: head.coverage.covered,
    sites: count(head),
    coverage: [head.coverage],
  });
  console.log(
    `${PREFIX} base=${base.ref} base-manifests=${String(released.coverage.covered)} ` +
      `base-settings=${String(count(released))} violations=${String(findings.length)}`,
  );
  if (findings.length === 0) return;
  console.error(
    `\nA shop upgraded from ${base.ref} does not start on this tree. The settings it stores ` +
      'cannot be reconciled with these declarations:',
  );
  for (const finding of findings) {
    console.error(`  - [${finding.kind}] ${finding.subject} ${finding.message}`);
  }
  process.exit(1);
}

try {
  main();
} catch (error) {
  refuse(`it failed: ${error instanceof Error ? error.message : String(error)}`);
}
