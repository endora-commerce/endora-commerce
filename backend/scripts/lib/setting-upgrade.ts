/**
 * The analysis of `check-setting-upgrade.ts`: would a database holding a
 * release's settings still boot on this tree?
 *
 * The boot reconciles every module's settings manifest into the database and
 * **throws** — the shop does not start — on four changes
 * (`packages/platform/src/kernel/settings/manifest-reconciler.ts`). This file
 * restates them as a comparison of two trees, and
 * `test/unit/settings/manifest-reconciler.test.ts` holds the two to one answer
 * over the same pairs of manifests.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ModuleSettingsManifest } from '@endora-commerce/contracts';

import {
  modulePopulationCoverage,
  vacuousModulePopulation,
  type ModulePopulationCoverage,
  type ModulePopulationInput,
} from './module-population.js';

export type SettingUpgradeFindingKind =
  | 'default-changed-without-previous'
  | 'value-type-changed'
  | 'setting-owner-changed'
  | 'group-owner-changed';

export interface SettingUpgradeFinding {
  readonly kind: SettingUpgradeFindingKind;
  /** The setting or group code. */
  readonly subject: string;
  readonly message: string;
}

export interface SettingUpgradeRefusal {
  readonly reason: string;
}

/** What the child process is told to load. Absolute paths. */
export interface ManifestReadPlan {
  /** The tree, symlinks resolved: where its `@endora-commerce/*` imports have to end. */
  readonly root: string;
  readonly contracts: string;
  readonly manifests: readonly string[];
}

export interface ManifestReadResult {
  readonly manifests: readonly ModuleSettingsManifest[];
  readonly failures: readonly string[];
}

/** One tree's declarations, and the population they were read from. */
export interface SettingSurface {
  readonly manifests: readonly ModuleSettingsManifest[];
  /** Registered modules, by the tree's own generated index, and how many were read. */
  readonly coverage: ModulePopulationCoverage;
}

export const MANIFEST_INDEX = 'backend/src/manifest-index.generated.ts';
const PLATFORM_LIFECYCLE = '@endora-commerce/platform/lifecycle';
const PLATFORM_LIFECYCLE_MANIFEST = 'packages/platform/src/lifecycle/manifest.ts';

// --- the comparison ---------------------------------------------------------

type DeclaredSetting = ModuleSettingsManifest['settings'][number];

/** The reconciler's own equality (`isJsonEqual`): `undefined` equals `undefined` only. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const show = (value: unknown): string => `\`${JSON.stringify(value) ?? 'undefined'}\``;

function declarations(manifests: readonly ModuleSettingsManifest[]): {
  readonly settings: ReadonlyMap<string, { readonly owner: string; readonly setting: DeclaredSetting }>;
  readonly groups: ReadonlyMap<string, string>;
} {
  const settings = new Map<string, { owner: string; setting: DeclaredSetting }>();
  const groups = new Map<string, string>();
  for (const manifest of manifests) {
    for (const group of manifest.groups) groups.set(group.code, manifest.moduleCode);
    for (const setting of manifest.settings) {
      settings.set(setting.code, { owner: manifest.moduleCode, setting });
    }
  }
  return { settings, groups };
}

/**
 * Every change between `base` and `head` the boot would refuse.
 *
 * A stored default is one of the values the release accepts: its `defaultValue`,
 * or a member of its own `previousDefaultValues` in a database that skipped it.
 * Head has to accept **each** of them, so dropping a name from the list is as
 * much a finding as never adding one, and a release that passes keeps every
 * older one bootable.
 *
 * A setting or group head no longer declares is not a finding: the reconciler
 * reports it as an orphan and boots.
 */
export function compareSettingSurfaces(
  base: readonly ModuleSettingsManifest[],
  head: readonly ModuleSettingsManifest[],
): readonly SettingUpgradeFinding[] {
  const before = declarations(base);
  const after = declarations(head);
  const findings: SettingUpgradeFinding[] = [];

  for (const [code, owner] of before.groups) {
    const now = after.groups.get(code);
    if (now !== undefined && now !== owner) {
      findings.push({
        kind: 'group-owner-changed',
        subject: code,
        message: `— the group belonged to \`${owner}\` and is now declared by \`${now}\`; the boot throws \`GroupCodeConflict\`. Keep it where it was, or give the new group a code of its own.`,
      });
    }
  }

  for (const [code, { owner, setting }] of before.settings) {
    const now = after.settings.get(code);
    if (now === undefined) continue;
    if (now.owner !== owner) {
      findings.push({
        kind: 'setting-owner-changed',
        subject: code,
        message: `— the setting belonged to \`${owner}\` and is now declared by \`${now.owner}\`; the boot throws \`SettingCodeConflict\`. Keep it where it was, or give the new setting a code of its own.`,
      });
    }
    // `string` → `secret` is the one type change the reconciler carries out.
    const sanctioned = setting.valueType === 'string' && now.setting.valueType === 'secret';
    if (setting.valueType !== now.setting.valueType && !sanctioned) {
      findings.push({
        kind: 'value-type-changed',
        subject: code,
        message: `— the type changed from \`${setting.valueType}\` to \`${now.setting.valueType}\`; the boot throws \`BreakingChangeRejected\`. Keep the type, or declare a new setting under a new code.`,
      });
    }
    const accepted = [now.setting.defaultValue, ...(now.setting.previousDefaultValues ?? [])];
    const missing = [setting.defaultValue, ...(setting.previousDefaultValues ?? [])].filter(
      (stored) => !accepted.some((value) => same(value, stored)),
    );
    if (missing.length > 0) {
      findings.push({
        kind: 'default-changed-without-previous',
        subject: code,
        message: `— a shop may hold the default ${missing.map(show).join(', ')}, and this tree declares ${show(now.setting.defaultValue)} without naming it; the boot throws \`BreakingChangeRejected\`. Add it to \`previousDefaultValues\` in the manifest of \`${now.owner}\`.`,
      });
    }
  }
  return findings;
}

// --- reading a tree ---------------------------------------------------------

/**
 * The manifest file of every module the tree's generated index registers — the
 * list the boot walks, so a module that is on disk and not registered is not
 * read and one that is registered and not on disk is a refusal.
 */
export function manifestFilesOf(
  root: string,
):
  | { readonly files: readonly string[]; readonly coverage: ModulePopulationCoverage }
  | SettingUpgradeRefusal {
  const indexPath = join(root, MANIFEST_INDEX);
  if (!existsSync(indexPath)) return { reason: `\`${indexPath}\` does not exist` };
  const registered = [
    ...readFileSync(indexPath, 'utf8').matchAll(/^import \{ manifest as [^}]*\} from '([^']+)';$/gm),
  ].map((match) => match[1] as string);

  const modulesDir = join(root, 'packages', 'modules');
  const candidates = new Map<string, string>([
    [join(root, PLATFORM_LIFECYCLE_MANIFEST), PLATFORM_LIFECYCLE],
  ]);
  for (const entry of existsSync(modulesDir) ? readdirSync(modulesDir, { withFileTypes: true }) : []) {
    const packagePath = join(modulesDir, entry.name, 'package.json');
    if (!entry.isDirectory() || !existsSync(packagePath)) continue;
    const { name } = JSON.parse(readFileSync(packagePath, 'utf8')) as { name?: string };
    if (name !== undefined) candidates.set(join(modulesDir, entry.name, 'src', 'manifest.ts'), name);
  }
  const files = [...candidates]
    .filter(([file, name]) => registered.includes(name) && existsSync(file))
    .map(([file]) => file);
  // A module is named here by its package, which is how the index imports it.
  const population: ModulePopulationInput = {
    registered,
    files,
    moduleIdOf: (path) => candidates.get(path) ?? null,
  };
  const vacuous = vacuousModulePopulation(population);
  if (vacuous !== null) return { reason: `under \`${root}\` ${vacuous}` };
  return { files, coverage: modulePopulationCoverage(population) };
}

/** Evaluate a tree's manifests in a process that resolves the platform's packages to that tree. */
export function readSettingSurface(root: string): SettingSurface | SettingUpgradeRefusal {
  const population = manifestFilesOf(root);
  if ('reason' in population) return population;

  const directory = mkdtempSync(join(tmpdir(), 'setting-surface-'));
  try {
    const planPath = join(directory, 'plan.json');
    const outPath = join(directory, 'out.json');
    const plan: ManifestReadPlan = {
      root: realpathSync(root),
      contracts: join(root, 'packages', 'contracts', 'src', 'index.ts'),
      manifests: population.files,
    };
    writeFileSync(planPath, JSON.stringify(plan));
    const child = spawnSync(
      process.execPath,
      [
        createRequire(import.meta.url).resolve('tsx/cli'),
        '--tsconfig',
        join(root, 'tsconfig.base.json'),
        fileURLToPath(new URL('./read-setting-manifests.ts', import.meta.url)),
        planPath,
        outPath,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    if (child.status !== 0 || !existsSync(outPath)) {
      const said = (child.stderr ?? '').split('\n').find((line) => /Error/.test(line));
      return { reason: `the manifests under \`${root}\` could not be evaluated: ${said ?? 'the process failed'}` };
    }
    const result = JSON.parse(readFileSync(outPath, 'utf8')) as ManifestReadResult;
    if (result.failures.length > 0) {
      return {
        reason:
          `${String(result.failures.length)} manifest(s) under \`${root}\` could not be evaluated: ` +
          result.failures.join('; '),
      };
    }
    if (!result.manifests.some((manifest) => manifest.settings.length > 0)) {
      return { reason: `no manifest under \`${root}\` declares a setting` };
    }
    return { manifests: result.manifests, coverage: population.coverage };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * `git archive` a release into a temporary directory; the caller removes it.
 *
 * Third-party packages come from this checkout: the archive carries no
 * `node_modules`, and what a manifest evaluates from them is `zod`. A release
 * whose manifests need something this checkout has not installed is a refusal of
 * {@link readSettingSurface}, never a shorter list.
 */
export function materialiseRelease(
  repoRoot: string,
  ref: string,
): { readonly root: string; readonly dispose: () => void } | SettingUpgradeRefusal {
  const directory = mkdtempSync(join(tmpdir(), 'setting-upgrade-base-'));
  const dispose = (): void => rmSync(directory, { recursive: true, force: true });
  try {
    const tarball = join(directory, 'release.tar');
    const root = join(directory, 'tree');
    mkdirSync(root);
    execFileSync(
      'git',
      ['archive', '--format=tar', '-o', tarball, ref, '--', 'packages', 'tsconfig.base.json', MANIFEST_INDEX],
      { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    execFileSync('tar', ['-x', '-f', tarball, '-C', root], { stdio: ['ignore', 'ignore', 'pipe'] });
    rmSync(tarball);
    linkInstalledPackages(repoRoot, root, '.');
    for (const parent of ['packages', join('packages', 'modules')]) {
      if (!existsSync(join(root, parent))) continue;
      for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
        if (entry.isDirectory()) linkInstalledPackages(repoRoot, root, join(parent, entry.name));
      }
    }
    return { root, dispose };
  } catch (error) {
    dispose();
    return { reason: `\`${ref}\` could not be extracted: ${(error as Error).message.split('\n')[0] ?? ''}` };
  }
}

function linkInstalledPackages(repoRoot: string, root: string, directory: string): void {
  const installed = join(repoRoot, directory, 'node_modules');
  const target = join(root, directory, 'node_modules');
  if (existsSync(installed) && !existsSync(target)) symlinkSync(installed, target);
}
