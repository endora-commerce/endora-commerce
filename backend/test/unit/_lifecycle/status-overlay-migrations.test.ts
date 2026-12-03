import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import {
  migrationCatalogueFor,
  runStatusCommand,
  type OperatorRuntime,
} from '@endora-commerce/platform/lifecycle';

import { configuredMigrations } from '../../../src/db/configured-migrations.js';
import { resolvedManifestEntries } from '../../../src/lifecycle/registered-manifests.js';

/**
 * Issue #1940 — this repository's `module:status` builds its migration
 * catalogue the way an instance's does, so a migration-less overlay module reads
 * "(no migrations)" in both runtimes and never "not known to this platform's
 * migration order".
 *
 * The instance's half is `packages/platform/src/lifecycle/commands/operator-entry.test.ts`.
 * This is the backend's, in the two levels `module-cli-resolved-registry.test.ts`
 * uses for the same scripts: the script is not run (it opens whatever
 * `DATABASE_URL` names), so the first assertion reads its source for the
 * expression, and the second drives that expression in-process over the
 * `example` deployment, selected for this file alone (OR-13), with the database
 * stubbed. `example_overlay` ships no migration.
 */
const DEPLOYMENT_ENV = { ...process.env, DEPLOYMENT: 'example' };
const OVERLAY = 'example_overlay';

describe('module:status in this repository — overlay migration coverage (#1940)', () => {
  it('the script supplies its catalogue through migrationCatalogueFor over its resolved entries', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../src/lifecycle/scripts/status.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toMatch(
      /migrations:\s*async \(\) => migrationCatalogueFor\(await configuredMigrations\(\), entries\)/,
    );
  });

  it('that catalogue makes `module:status example_overlay` say "(no migrations)"', async () => {
    const entries = await resolvedManifestEntries(DEPLOYMENT_ENV);
    expect(entries.find((entry) => entry.manifest.id === OVERLAY)?.origin).toBe('overlay');
    const out: string[] = [];
    const runtime: OperatorRuntime = {
      resources: () =>
        Promise.resolve({
          orm: { migrator: { getExecuted: () => Promise.resolve([]) } },
          em: () => ({ find: () => Promise.resolve([]) }),
          redis: {},
        } as never),
      entries,
      migrations: async () => migrationCatalogueFor(await configuredMigrations(DEPLOYMENT_ENV), entries),
      out: (line) => void out.push(line),
      err: () => undefined,
    };
    expect(await runStatusCommand([OVERLAY], runtime)).toBe(0);
    const text = out.join('');
    expect(text).toMatch(new RegExp(`^${OVERLAY}\\s+`, 'm'));
    expect(text).toContain('MIGRATIONS  (no migrations)');
    expect(text).not.toContain('not known');
  }, 120_000);
});
