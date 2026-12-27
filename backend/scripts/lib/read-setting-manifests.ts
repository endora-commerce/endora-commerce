/**
 * Child process of `check-setting-upgrade.ts`: evaluate one tree's module
 * manifests and write what they declare as JSON.
 *
 * A process of its own, one per tree, because `tsx` takes **one** tsconfig per
 * process and each tree has to resolve `@endora-commerce/*` to its own sources:
 * a released manifest built with today's `defineModuleSettingsManifest` would be
 * the released declaration rewritten by the code under test.
 *
 * Usage: `tsx --tsconfig <tree>/tsconfig.base.json read-setting-manifests.ts <plan.json> <out.json>`
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import type { ModuleSettingsManifest } from '@endora-commerce/contracts';

import type { ManifestReadPlan, ManifestReadResult } from './setting-upgrade.js';

type ModuleExports = Record<string, unknown>;

const [planPath, outPath] = process.argv.slice(2);
if (planPath === undefined || outPath === undefined) {
  throw new Error('read-setting-manifests needs a plan and an output path');
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as ManifestReadPlan;
const load = async (path: string): Promise<ModuleExports> =>
  (await import(pathToFileURL(path).href)) as ModuleExports;

const contracts = await load(plan.contracts);
// The boot's own derivation (`collectRegisteredSettingsManifests`): a module's
// recent-activity settings are declared beside its manifest, not inside it.
const withRecentActivity = contracts['settingsManifestWithRecentActivity'] as
  | ((manifest: unknown, recentActivity: unknown) => ModuleSettingsManifest | undefined)
  | undefined;

const manifests: ModuleSettingsManifest[] = [];
const failures: string[] = [];
for (const path of plan.manifests) {
  try {
    const module = await load(path);
    const manifest = module['manifest'] as { settings?: ModuleSettingsManifest } | undefined;
    if (manifest === undefined) {
      failures.push(`${path}: exports no \`manifest\``);
      continue;
    }
    const settings =
      withRecentActivity === undefined
        ? manifest.settings
        : withRecentActivity(manifest, module['recentActivity']);
    if (settings !== undefined) manifests.push(settings);
  } catch (error) {
    failures.push(`${path}: ${(error as Error).message.split('\n')[0] ?? ''}`);
  }
}
writeFileSync(outPath, JSON.stringify({ manifests, failures } satisfies ManifestReadResult));
