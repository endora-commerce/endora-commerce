/**
 * Small checkouts for `check-setting-upgrade`: modules whose manifests declare
 * the settings given, the generated index that registers them, and a contracts
 * package holding the one function the reader calls.
 *
 * `SETTING_UPGRADE_CASES` is shared by three readers — the check's companion
 * test, its red proofs in the inventory and the reconciler's own test — so what
 * the check reports and what the boot refuses are asked over the same pairs.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { ModuleSettingsManifest } from '@endora-commerce/contracts';

import {
  compareSettingSurfaces,
  readSettingSurface,
  type SettingUpgradeFinding,
  type SettingUpgradeFindingKind,
} from '../../scripts/lib/setting-upgrade.js';

type Setting = ModuleSettingsManifest['settings'][number];

/** One module, `probe`, with one setting in its own group. */
export function declaring(
  setting: Partial<Setting> = {},
  options: { readonly module?: string; readonly groupModule?: string } = {},
): ModuleSettingsManifest[] {
  const moduleCode = options.module ?? 'probe';
  const groupModule = options.groupModule ?? 'probe';
  const manifests = new Map<string, ModuleSettingsManifest>();
  const of = (code: string): ModuleSettingsManifest => {
    const manifest = manifests.get(code) ?? { moduleCode: code, groups: [], settings: [] };
    manifests.set(code, manifest);
    return manifest;
  };
  of(groupModule).groups.push({ code: 'probe', name: 'Probe' });
  of(moduleCode).settings.push({
    code: 'probe.zone',
    name: 'Zone',
    groupCode: 'probe',
    valueType: 'string',
    defaultValue: 'Europe/Warsaw',
    ...setting,
  } as Setting);
  return [...manifests.values()];
}

export interface SettingUpgradeCase {
  readonly name: string;
  readonly base: ModuleSettingsManifest[];
  readonly head: ModuleSettingsManifest[];
  /** What the check reports, and `null` where the shop starts. */
  readonly expected: SettingUpgradeFindingKind | null;
}

export const SETTING_UPGRADE_CASES: readonly SettingUpgradeCase[] = [
  {
    name: 'a default changed and the former one not named',
    base: declaring(),
    head: declaring({ defaultValue: '' }),
    expected: 'default-changed-without-previous',
  },
  {
    name: 'a default changed beside a list that names another value',
    base: declaring(),
    head: declaring({ defaultValue: '', previousDefaultValues: ['Europe/Berlin'] }),
    expected: 'default-changed-without-previous',
  },
  {
    name: 'a value type changed',
    base: declaring(),
    head: declaring({ valueType: 'json' }),
    expected: 'value-type-changed',
  },
  {
    name: 'a setting moved to another module',
    base: declaring(),
    head: declaring({}, { module: 'other' }),
    expected: 'setting-owner-changed',
  },
  {
    name: 'a group moved to another module',
    base: declaring(),
    head: declaring({}, { groupModule: 'other' }),
    expected: 'group-owner-changed',
  },
  { name: 'nothing changed', base: declaring(), head: declaring(), expected: null },
  {
    name: 'a default changed and the former one named',
    base: declaring(),
    head: declaring({ defaultValue: '', previousDefaultValues: ['Europe/Warsaw'] }),
    expected: null,
  },
  {
    name: 'a `string` setting made `secret`',
    base: declaring({ defaultValue: '' }),
    head: declaring({ valueType: 'secret', defaultValue: '' }),
    expected: null,
  },
  {
    name: 'a name and a description changed',
    base: declaring(),
    head: declaring({ name: 'Time zone', description: 'The zone dates are shown in.' }),
    expected: null,
  },
  {
    name: 'a setting no longer declared',
    base: declaring(),
    head: declaring({ code: 'probe.other' }),
    expected: null,
  },
];

const CONTRACTS = [
  'export const settingsManifestWithRecentActivity = (manifest, recentActivity) =>',
  '  recentActivity === undefined',
  '    ? manifest.settings',
  '    : { ...manifest.settings, settings: [...(manifest.settings?.settings ?? []), ...recentActivity.settings] };',
  '',
].join('\n');

export interface SettingCheckout {
  readonly root: string;
  write(path: string, content: string): void;
  /** Replace what the modules declare. */
  declare(manifests: readonly ModuleSettingsManifest[]): void;
  git(...args: string[]): void;
  dispose(): void;
}

export function createSettingCheckout(manifests: readonly ModuleSettingsManifest[]): SettingCheckout {
  const root = mkdtempSync(join(tmpdir(), 'setting-checkout-'));
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const declare = (declared: readonly ModuleSettingsManifest[]): void => {
    for (const manifest of declared) {
      const base = `packages/modules/${manifest.moduleCode}`;
      write(`${base}/package.json`, JSON.stringify({ name: `@endora-commerce/mod-${manifest.moduleCode}` }));
      write(
        `${base}/src/manifest.ts`,
        // Through the package name, as a real manifest imports it: the reader
        // has to resolve it inside this tree.
        "import * as contracts from '@endora-commerce/contracts';\n" +
          'void contracts;\n' +
          `export const manifest = { id: '${manifest.moduleCode}', settings: ${JSON.stringify(manifest)} };\n`,
      );
    }
    write(
      'backend/src/manifest-index.generated.ts',
      declared
        .map(
          ({ moduleCode }, index) =>
            `import { manifest as manifest${String(index)} } from '@endora-commerce/mod-${moduleCode}';\n`,
        )
        .join(''),
    );
  };
  write('packages/contracts/src/index.ts', CONTRACTS);
  write(
    'tsconfig.base.json',
    JSON.stringify({
      compilerOptions: {
        module: 'ESNext',
        moduleResolution: 'Bundler',
        baseUrl: '.',
        paths: { '@endora-commerce/contracts': ['./packages/contracts/src/index.ts'] },
      },
    }),
  );
  write('package.json', JSON.stringify({ type: 'module' }));
  declare(manifests);
  return {
    root,
    write,
    declare,
    git: (...args) => {
      execFileSync(
        'git',
        ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', ...args],
        { cwd: root, stdio: 'ignore' },
      );
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Both trees written to disk, read back the way a run reads them, and compared. */
export function settingUpgradeFindings(
  base: readonly ModuleSettingsManifest[],
  head: readonly ModuleSettingsManifest[],
): readonly SettingUpgradeFinding[] {
  const checkouts = [base, head].map((manifests) => createSettingCheckout(manifests));
  try {
    const [released, current] = checkouts.map(({ root }) => {
      const surface = readSettingSurface(root);
      if ('reason' in surface) throw new Error(surface.reason);
      return surface.manifests;
    });
    return compareSettingSurfaces(released!, current!);
  } finally {
    for (const checkout of checkouts) checkout.dispose();
  }
}
