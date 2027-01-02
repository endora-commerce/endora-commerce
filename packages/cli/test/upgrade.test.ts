/**
 * `endora upgrade` — one release to the next (`specs/140-instance-upgrade/`).
 *
 * Every case here stands on a tree written to a temporary directory and on two
 * injected seams: the registry (which versions are published) and the step
 * runner (what would have been spawned). So a case asserts the **decisions** —
 * which line of which manifest moves, which lockfile entry is dropped, which
 * command runs in which directory — and none of them needs a network or a
 * package manager. What those decisions do to a real instance against npmjs is
 * measured outside this file and recorded in the spec (M1…M7).
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  compareVersions,
  pruneLockfile,
  rewriteManifestText,
  rewriteRange,
  runUpgrade,
  UpgradeHostError,
  UpgradeInputError,
  type RegistryPeers,
  type RegistryProbe,
  type UpgradeStep,
  runUpgradeFinish,
} from '../src/upgrade/index.js';
import { reaches } from '../src/lib/version-range.js';
import { planInstance, type PlanInput } from '../src/new-instance/template.js';

const SCOPE = '@endora-commerce/';

const scratch: string[] = [];
afterEach(() => {
  while (scratch.length > 0) rmSync(scratch.pop()!, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'endora-upgrade-'));
  scratch.push(dir);
  return dir;
}

function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf8');
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** The release this CLI says it belongs to — the population that moves. */
const RELEASE_NAMES = [
  'admin-shell',
  'cli',
  'contracts',
  'mod-settings',
  'page-builder-core',
  'platform',
].map((name) => `${SCOPE}${name}`);

function releaseIndex(root: string, version = '0.1.0'): string {
  const file = join(root, 'release-index.json');
  write(
    file,
    json({
      packages: RELEASE_NAMES.map((name) => ({ name, version })),
      packageManager: 'pnpm@9.15.0',
    }),
  );
  return file;
}

/** A pnpm 9 lockfile holding the given package keys, each with a body. */
function lockfile(keys: readonly string[]): string {
  const body = keys.map((key) => `  '${key}':\n    resolution: {integrity: sha512-x}\n`).join('\n');
  const snapshots = keys.map((key) => `  '${key}': {}\n`).join('\n');
  return (
    "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n\nimporters:\n\n  .:\n" +
    `    dependencies:\n      '${SCOPE}platform':\n        specifier: ^0.1.0\n        version: 0.1.0\n\n` +
    `packages:\n\n${body}\nsnapshots:\n\n${snapshots}`
  );
}

interface Tree {
  readonly root: string;
  readonly instance: string;
  readonly storefront: string;
  readonly index: string;
}

/**
 * An instance at `installed`, as `endora install` leaves one: three members,
 * an exact `contracts` pin, a module of the same scope versioned on its own,
 * a third-party range, and the storefront beside it.
 */
function tree(options: { installed?: string; ranges?: string; storefront?: boolean } = {}): Tree {
  const installed = options.installed ?? '0.1.0';
  const ranges = options.ranges ?? installed;
  const root = temp();
  const instance = join(root, 'acme-shop');
  write(
    join(instance, 'package.json'),
    json({
      name: 'acme-shop',
      private: true,
      scripts: { setup: 'pnpm run generate && pnpm run build', upgrade: 'endora upgrade' },
      dependencies: {
        [`${SCOPE}contracts`]: ranges,
        [`${SCOPE}mod-inpost`]: '^0.10.0',
        [`${SCOPE}mod-settings`]: `^${ranges}`,
        [`${SCOPE}platform`]: `^${ranges}`,
        react: '^19',
      },
      devDependencies: { [`${SCOPE}cli`]: `^${ranges}`, typescript: '^5.9.3' },
    }),
  );
  write(join(instance, 'pnpm-workspace.yaml'), 'packages:\n  - backend\n  - admin\n');
  write(join(instance, 'backend', 'package.json'), json({ name: 'acme-shop-backend' }));
  write(
    join(instance, 'admin', 'package.json'),
    json({
      name: 'acme-shop-admin',
      dependencies: { [`${SCOPE}admin-shell`]: `^${ranges}` },
      devDependencies: { [`${SCOPE}cli`]: `^${ranges}`, vite: '^7' },
    }),
  );
  write(
    join(instance, 'node_modules', '@endora-commerce', 'platform', 'package.json'),
    json({ name: `${SCOPE}platform`, version: installed }),
  );
  write(
    join(instance, 'pnpm-lock.yaml'),
    lockfile([
      `${SCOPE}platform@${installed}`,
      `${SCOPE}contracts@${installed}`,
      `${SCOPE}page-builder-core@${installed}`,
      `${SCOPE}mod-inpost@0.10.0`,
      'react@19.3.0',
    ]),
  );
  const storefront = join(root, 'acme-shop-storefront');
  if (options.storefront !== false) {
    write(
      join(storefront, 'package.json'),
      json({
        name: 'acme-shop-storefront',
        dependencies: {
          [`${SCOPE}contracts`]: ranges,
          [`${SCOPE}page-builder-core`]: `^${ranges}`,
          next: '^15.5.15',
        },
      }),
    );
    write(
      join(storefront, 'pnpm-lock.yaml'),
      lockfile([`${SCOPE}contracts@${installed}`, `${SCOPE}page-builder-core@${installed}`]),
    );
  }
  return { root, instance, storefront, index: releaseIndex(root) };
}

/** A registry that publishes every release package at each of `versions`. */
function registry(versions: readonly string[], missing: readonly string[] = []): RegistryProbe {
  return async (name, spec) => {
    if (spec === 'latest') return versions[versions.length - 1] ?? null;
    if (missing.includes(`${name}@${spec}`)) return null;
    return versions.includes(spec) ? spec : null;
  };
}

/** A registry whose packages need no library at all. */
const NO_PEERS: RegistryPeers = async () => ({ peers: {}, optional: [] });

/** A runner that records and answers 0, or the given code for one step. */
function recorder(fail?: { id: UpgradeStep['id']; code: number }): {
  readonly ran: UpgradeStep[];
  readonly run: (step: UpgradeStep) => Promise<number>;
} {
  const ran: UpgradeStep[] = [];
  return {
    ran,
    run: async (step) => {
      ran.push(step);
      return fail !== undefined && fail.id === step.id ? fail.code : 0;
    },
  };
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

function deps(file: string): Record<string, string> {
  const manifest = JSON.parse(read(file)) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return { ...manifest.dependencies, ...manifest.devDependencies };
}

// ---------------------------------------------------------------------------
// FR-003 — a range keeps its operator
// ---------------------------------------------------------------------------

describe('rewriteRange — the operator survives, the version moves (FR-003)', () => {
  it('an exact pin stays exact, `^` stays `^`, `~` stays `~`', () => {
    expect(rewriteRange('0.101.0', '0.101.1')).toBe('0.101.1');
    expect(rewriteRange('^0.101.0', '0.102.0')).toBe('^0.102.0');
    expect(rewriteRange('~0.101.0', '0.101.1')).toBe('~0.101.1');
    expect(rewriteRange('0.101.1-rc.1', '0.101.1')).toBe('0.101.1');
  });

  it('a spec that is not a version range is not ours to move', () => {
    for (const spec of [
      'file:../cli.tgz',
      'link:../cli',
      'workspace:*',
      'npm:@other/cli@1.0.0',
      'latest',
      '>=0.100.0',
      '*',
      'https://example.com/cli.tgz',
      '0.101.x',
    ]) {
      expect(rewriteRange(spec, '0.101.1'), spec).toBeNull();
    }
  });
});

describe('compareVersions', () => {
  it('orders by number, and a pre-release before its release', () => {
    expect(compareVersions('0.101.1', '0.101.0')).toBeGreaterThan(0);
    expect(compareVersions('0.99.9', '0.100.0')).toBeLessThan(0);
    expect(compareVersions('0.101.1', '0.101.1')).toBe(0);
    expect(compareVersions('0.102.0-rc.1', '0.102.0')).toBeLessThan(0);
    expect(compareVersions('0.102.0-rc.1', '0.101.9')).toBeGreaterThan(0);
  });
});

describe('rewriteManifestText — only release packages move, and nothing else changes (FR-002, FR-003)', () => {
  const names = new Set(RELEASE_NAMES);

  it('rewrites the release ranges in place and leaves every other byte alone', () => {
    const text =
      '{\n    "name": "x",\n    "dependencies": {\n' +
      `        "${SCOPE}contracts": "0.1.0",\n` +
      `        "${SCOPE}mod-inpost": "^0.10.0",\n` +
      `        "${SCOPE}platform": "^0.1.0",\n` +
      '        "react": "^19"\n    },\n' +
      `    "devDependencies": { "${SCOPE}cli": "file:../cli.tgz" }\n}\n`;
    const result = rewriteManifestText(text, names, '0.2.0');
    expect(result.text).toBe(
      text
        .replace(`"${SCOPE}contracts": "0.1.0"`, `"${SCOPE}contracts": "0.2.0"`)
        .replace(`"${SCOPE}platform": "^0.1.0"`, `"${SCOPE}platform": "^0.2.0"`),
    );
    expect(result.changes).toEqual([
      { name: `${SCOPE}contracts`, from: '0.1.0', to: '0.2.0' },
      { name: `${SCOPE}platform`, from: '^0.1.0', to: '^0.2.0' },
    ]);
    // That module is not in the release, so it is reported rather than
    // silently skipped; the third-party range is nobody's business here.
    expect(result.left).toEqual([
      { name: `${SCOPE}cli`, spec: 'file:../cli.tgz', why: 'not a version range' },
      { name: `${SCOPE}mod-inpost`, spec: '^0.10.0', why: 'not part of this release' },
    ]);
    expect(result.declared).toEqual([`${SCOPE}contracts`, `${SCOPE}platform`]);
  });

  it('a manifest already at the target changes nothing', () => {
    const text = json({ dependencies: { [`${SCOPE}contracts`]: '0.2.0', [`${SCOPE}platform`]: '^0.2.0' } });
    const result = rewriteManifestText(text, names, '0.2.0');
    expect(result.text).toBe(text);
    expect(result.changes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// FR-004 — the lockfile forgets the release it is leaving
// ---------------------------------------------------------------------------

describe('pruneLockfile — auto-installed peers are re-resolved, not kept (FR-004, M4)', () => {
  const names = new Set(RELEASE_NAMES);

  it('drops every package and snapshot entry naming a release package at another version', () => {
    const text = lockfile([
      `${SCOPE}page-builder-core@0.1.0`,
      `${SCOPE}platform@0.2.0`,
      `${SCOPE}mod-inpost@0.10.0`,
      'react@19.3.0',
    ]).replace(
      `  '${SCOPE}platform@0.2.0': {}\n`,
      `  '${SCOPE}platform@0.2.0(${SCOPE}page-builder-core@0.1.0)': {}\n`,
    );
    const result = pruneLockfile(text, names, '0.2.0');
    expect(result.dropped).toEqual([
      `${SCOPE}page-builder-core@0.1.0`,
      `${SCOPE}page-builder-core@0.1.0`,
      `${SCOPE}platform@0.2.0(${SCOPE}page-builder-core@0.1.0)`,
    ]);
    expect(result.text).not.toContain('page-builder-core@0.1.0');
    expect(result.text).toContain(`'${SCOPE}platform@0.2.0':`);
    expect(result.text).toContain(`'${SCOPE}mod-inpost@0.10.0':`);
    expect(result.text).toContain("'react@19.3.0':");
    // The importers are pnpm's to reconcile against the new specifiers.
    expect(result.text).toContain('importers:');
  });

  it('a lockfile already at the target is returned unchanged', () => {
    const text = lockfile([`${SCOPE}platform@0.2.0`, 'react@19.3.0']);
    const result = pruneLockfile(text, names, '0.2.0');
    expect(result.text).toBe(text);
    expect(result.dropped).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The verb
// ---------------------------------------------------------------------------

describe('runUpgrade — moves the release, installs, runs `setup` (FR-001, FR-006)', () => {
  it('rewrites every member and the storefront, then runs three commands in order', async () => {
    const t = tree();
    const runner = recorder();
    const result = await runUpgrade({
      cwd: join(t.instance, 'admin'),
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });

    expect(result.exitCode).toBe(0);
    expect(result.upToDate).toBe(false);
    expect([result.from, result.to]).toEqual(['0.1.0', '0.2.0']);
    expect(deps(join(t.instance, 'package.json'))).toEqual({
      [`${SCOPE}contracts`]: '0.2.0',
      [`${SCOPE}mod-inpost`]: '^0.10.0',
      [`${SCOPE}mod-settings`]: '^0.2.0',
      [`${SCOPE}platform`]: '^0.2.0',
      react: '^19',
      [`${SCOPE}cli`]: '^0.2.0',
      typescript: '^5.9.3',
    });
    expect(deps(join(t.instance, 'admin', 'package.json'))).toEqual({
      [`${SCOPE}admin-shell`]: '^0.2.0',
      [`${SCOPE}cli`]: '^0.2.0',
      vite: '^7',
    });
    expect(deps(join(t.storefront, 'package.json'))).toEqual({
      [`${SCOPE}contracts`]: '0.2.0',
      [`${SCOPE}page-builder-core`]: '^0.2.0',
      next: '^15.5.15',
    });
    expect(read(join(t.instance, 'pnpm-lock.yaml'))).not.toMatch(/@endora-commerce\/[a-z-]+@0\.1\.0/);
    expect(read(join(t.instance, 'pnpm-lock.yaml'))).toContain(`'${SCOPE}mod-inpost@0.10.0':`);
    expect(read(join(t.storefront, 'pnpm-lock.yaml'))).not.toContain('@0.1.0');

    expect(runner.ran.map((step) => [step.id, step.bin, step.argv.join(' '), step.cwd])).toEqual([
      ['install', 'pnpm', 'install --no-frozen-lockfile', t.instance],
      // Handed to the CLI the install just put there (#1848): it re-renders the wiring
      // with its own template, then runs `setup`.
      ['setup', 'pnpm', 'exec endora upgrade --finish', t.instance],
      ['storefront-install', 'pnpm', 'install --no-frozen-lockfile', t.storefront],
    ]);
    // FR-006: each is printed before it runs, as a person types it.
    const printed = result.lines.join('\n');
    expect(printed).toContain('[1/3] pnpm install --no-frozen-lockfile');
    expect(printed).toContain('[2/3] pnpm exec endora upgrade --finish');
    expect(printed).toContain(`[3/3] pnpm install --no-frozen-lockfile   # in ${t.storefront}`);
    expect(printed).toContain(`${SCOPE}mod-inpost ^0.10.0 — not part of this release`);
  });

  it('with no version, takes the registry\'s latest of the platform', async () => {
    const t = tree();
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      registry: registry(['0.1.0', '0.1.1', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.to).toBe('0.2.0');
    expect(result.lines.join('\n')).toContain("the registry's latest");
    expect(deps(join(t.instance, 'package.json'))[`${SCOPE}platform`]).toBe('^0.2.0');
  });

  it('a failing step exits with its own code and prints what is left (FR-006)', async () => {
    const t = tree();
    const runner = recorder({ id: 'setup', code: 70 });
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.exitCode).toBe(70);
    expect(runner.ran.map((step) => step.id)).toEqual(['install', 'setup']);
    const printed = result.lines.join('\n');
    expect(printed).toContain(
      'pnpm exec endora upgrade --finish failed (exit 70). Remaining steps, in order:',
    );
    expect(printed).toContain(`cd ${t.instance} && pnpm exec endora upgrade --finish`);
    expect(printed).toContain(`cd ${t.storefront} && pnpm install --no-frozen-lockfile`);
  });

  it('`--no-storefront` leaves the storefront exactly as it was', async () => {
    const t = tree();
    const before = read(join(t.storefront, 'package.json'));
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      storefront: false,
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.storefrontDir).toBeNull();
    expect(read(join(t.storefront, 'package.json'))).toBe(before);
    expect(runner.ran.map((step) => step.id)).toEqual(['install', 'setup']);
  });

  it('no storefront beside the instance is not a refusal', async () => {
    const t = tree({ storefront: false });
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.exitCode).toBe(0);
    expect(result.storefrontDir).toBeNull();
    expect(runner.ran.map((step) => step.id)).toEqual(['install', 'setup']);
  });
});

describe('runUpgrade — already there is a no-op that says so (FR-007)', () => {
  it('writes nothing, runs nothing, exits 0', async () => {
    const t = tree({ installed: '0.2.0' });
    const before = [
      read(join(t.instance, 'package.json')),
      read(join(t.instance, 'pnpm-lock.yaml')),
      read(join(t.storefront, 'package.json')),
    ];
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.exitCode).toBe(0);
    expect(result.upToDate).toBe(true);
    expect(runner.ran).toEqual([]);
    expect([
      read(join(t.instance, 'package.json')),
      read(join(t.instance, 'pnpm-lock.yaml')),
      read(join(t.storefront, 'package.json')),
    ]).toEqual(before);
    expect(result.lines.join('\n')).toContain('already at 0.2.0 — nothing to do');
  });

  it('ranges at the target over an install that is not is NOT up to date — the install still runs', async () => {
    // A run whose install step failed leaves exactly this tree behind.
    const t = tree({ installed: '0.1.0', ranges: '0.2.0' });
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.upToDate).toBe(false);
    expect(runner.ran.map((step) => step.id)).toEqual(['install', 'setup', 'storefront-install']);
  });
});

describe('runUpgrade — over a scaffold that names its release exactly (M8 fixed)', () => {
  it('moves every exact pin to the new version and keeps it exact, in every member and the storefront', async () => {
    const t = tree();
    // What a scaffold writes since M8: every release package at exactly X.
    for (const file of [
      join(t.instance, 'package.json'),
      join(t.instance, 'admin', 'package.json'),
      join(t.storefront, 'package.json'),
    ]) {
      writeFileSync(file, read(file).replace(/"\^0\.1\.0"/g, '"0.1.0"'), 'utf8');
    }
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.exitCode).toBe(0);
    for (const file of [
      join(t.instance, 'package.json'),
      join(t.instance, 'admin', 'package.json'),
      join(t.storefront, 'package.json'),
    ]) {
      for (const [name, range] of Object.entries(deps(file))) {
        if (!name.startsWith(SCOPE) || name === `${SCOPE}mod-inpost`) continue;
        expect(range, `${file}: ${name}`).toBe('0.2.0');
      }
    }
    expect(deps(join(t.instance, 'package.json'))[`${SCOPE}mod-inpost`]).toBe('^0.10.0');
    expect(runner.ran.map((step) => step.id)).toEqual(['install', 'setup', 'storefront-install']);
  });
});

describe('runUpgrade — a scaffold of an older release, already mixed (M8)', () => {
  it('reports the release the manifest names, and repairs the pin a caret overtook', async () => {
    // `create-endora-commerce@0.101.0` run after 0.101.1 was out writes
    // `^0.101.0` everywhere and `contracts` exactly at 0.101.0, and installs
    // the platform at 0.101.1: two copies of the contracts from the first day.
    const t = tree({ installed: '0.2.0', ranges: '0.1.0' });
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect([result.from, result.to, result.upToDate]).toEqual(['0.1.0', '0.2.0', false]);
    expect(result.lines[0]).toContain(': 0.1.0 → 0.2.0');
    expect(deps(join(t.instance, 'package.json'))[`${SCOPE}contracts`]).toBe('0.2.0');
    expect(runner.ran.map((step) => step.id)).toEqual(['install', 'setup', 'storefront-install']);
  });
});

describe('runUpgrade — the root’s MikroORM and ioredis move with the platform (issue #2042)', () => {
  /** What the platform declared at 0.112.0 and at 0.113.0, on npmjs — and `ioredis` moved with it (#2662). */
  const AT_6 = { '@mikro-orm/core': '^6', '@mikro-orm/migrations': '^6', '@mikro-orm/postgresql': '^6', ioredis: '^5.10.1' };
  const AT_7 = {
    '@mikro-orm/core': '^7.2.11',
    '@mikro-orm/decorators': '^7.2.11',
    '@mikro-orm/migrations': '^7.2.11',
    '@mikro-orm/postgresql': '^7.2.11',
    ioredis: '^6.2.0',
  };

  /** An instance of 0.112.0: the root holds the ranges its platform declared that day, or `orm`. */
  function shaped(orm: Record<string, string> = {}, installed = '0.112.0'): Tree {
    const t = tree({ installed });
    const file = join(t.instance, 'package.json');
    const manifest = JSON.parse(read(file)) as { devDependencies: Record<string, string> };
    Object.assign(manifest.devDependencies, {
      '@mikro-orm/core': '^6',
      '@mikro-orm/migrations': '^6',
      '@mikro-orm/postgresql': '^6',
      ioredis: '^5.10.1',
      ...orm,
    });
    write(file, json(manifest));
    write(
      join(t.instance, 'node_modules', '@endora-commerce', 'platform', 'package.json'),
      json({ name: `${SCOPE}platform`, version: installed, peerDependencies: installed === '0.112.0' ? AT_6 : AT_7 }),
    );
    return t;
  }

  function upgrade(t: Tree, over: Partial<Parameters<typeof runUpgrade>[0]> = {}) {
    const runner = recorder();
    const asked: string[] = [];
    const run = runUpgrade({
      cwd: t.instance,
      version: '0.113.0',
      registry: registry(['0.112.0', '0.113.0']),
      registryPeers: NO_PEERS,
      registryRanges: async (name, version) => {
        asked.push(`${name}@${version}`);
        return version === '0.113.0' ? AT_7 : null;
      },
      releaseIndexFile: t.index,
      run: runner.run,
      ...over,
    });
    return { run, ran: runner.ran, asked };
  }

  const orm = (t: Tree): Record<string, string> =>
    Object.fromEntries(
      Object.entries(deps(join(t.instance, 'package.json'))).filter(([name]) => name.startsWith('@mikro-orm/')),
    );

  it('moves them before the install, says so, and touches no other line of the manifest', async () => {
    const t = shaped();
    const before = read(join(t.instance, 'package.json'));
    let atInstall = '';
    const { run, asked } = upgrade(t, {
      run: async (step) => {
        if (step.id === 'install') atInstall = read(join(t.instance, 'package.json'));
        return 0;
      },
    });
    const result = await run;
    expect(result.exitCode).toBe(0);
    expect(asked).toEqual([`${SCOPE}platform@0.113.0`]);
    expect(atInstall).toBe(before.replaceAll('0.112.0', '0.113.0').replaceAll('"^6"', '"^7.2.11"').replace('^5.10.1', '^6.2.0'));
    expect(result.lines).toContain(
      `  package.json: @mikro-orm/core ^6 → ^7.2.11 — what ${SCOPE}platform 0.113.0 runs on`,
    );
    expect(result.lines).toContain(`  package.json: ioredis ^5.10.1 → ^6.2.0 — what ${SCOPE}platform 0.113.0 runs on`);
  });

  it('lists them in a dry run, which writes nothing', async () => {
    const t = shaped();
    const before = read(join(t.instance, 'package.json'));
    const { run, ran } = upgrade(t, { dryRun: true });
    const printed = (await run).lines.join('\n');
    for (const name of ['core', 'migrations', 'postgresql']) expect(printed).toContain(`@mikro-orm/${name} ^6 → ^7.2.11`);
    expect(read(join(t.instance, 'package.json'))).toBe(before);
    expect(ran).toEqual([]);
  });

  it('keeps an exact pin exact and `~` a `~`; the same and a newer range stay, the newer one named', async () => {
    const t = shaped({ '@mikro-orm/core': '6.4.0', '@mikro-orm/migrations': '~7.2', '@mikro-orm/postgresql': '^7.3.0', '@mikro-orm/decorators': '7.2.11' });
    const result = await upgrade(t).run;
    expect(orm(t)).toEqual({
      '@mikro-orm/core': '7.2.11',
      '@mikro-orm/decorators': '7.2.11',
      '@mikro-orm/migrations': '~7.2.11',
      '@mikro-orm/postgresql': '^7.3.0',
    });
    const printed = result.lines.join('\n');
    expect(printed).toContain('left as written: @mikro-orm/postgresql ^7.3.0 — newer than this release needs');
    expect(printed).not.toContain('left as written: @mikro-orm/decorators');
  });

  it('names a package the platform does not declare, and leaves it', async () => {
    const t = shaped({ '@mikro-orm/cli': '^6' });
    const result = await upgrade(t).run;
    expect(orm(t)['@mikro-orm/cli']).toBe('^6');
    expect(result.lines.join('\n')).toContain('left as written: @mikro-orm/cli ^6 — not declared by the platform');
  });

  it('refuses a range it cannot compare, naming each and what to write; written by hand, it is taken', async () => {
    const t = shaped({ '@mikro-orm/core': '>=6', '@mikro-orm/postgresql': 'latest' });
    const before = read(join(t.instance, 'package.json'));
    const { run, ran } = upgrade(t);
    await expect(run).rejects.toBeInstanceOf(UpgradeInputError);
    await expect(run).rejects.toThrow(/core as `>=6`[\s\S]*Set it to `\^7\.2\.11`[\s\S]*postgresql as `latest`[\s\S]*Nothing was written/);
    expect(read(join(t.instance, 'package.json'))).toBe(before);
    expect(ran).toEqual([]);

    const bound = shaped({ '@mikro-orm/core': '>=7 <9' });
    await upgrade(bound, { registryRanges: async () => ({ ...AT_7, '@mikro-orm/core': '>=7 <9' }) }).run;
    expect(orm(bound)['@mikro-orm/core']).toBe('>=7 <9');
  });

  it('stops before it writes when the registry does not say what the platform declares', async () => {
    const t = shaped();
    const before = read(join(t.instance, 'package.json'));
    const { run, ran } = upgrade(t, { registryRanges: async () => null });
    await expect(run).rejects.toBeInstanceOf(UpgradeHostError);
    await expect(run).rejects.toThrow(/did not answer what @endora-commerce\/platform@0\.113\.0 declares[\s\S]*Nothing was written/);
    expect(read(join(t.instance, 'package.json'))).toBe(before);
    expect(ran).toEqual([]);
  });

  it('puts right an instance whose packages moved and whose MikroORM did not, from the installed platform', async () => {
    const t = shaped({}, '0.113.0');
    const { run, ran, asked } = upgrade(t);
    await run;
    expect(orm(t)['@mikro-orm/core']).toBe('^7.2.11');
    expect(ran.map((step) => step.id)).toEqual(['install', 'setup']);
    expect(asked).toEqual([]);

    const again = await upgrade(t).run;
    expect(again.upToDate).toBe(true);
  });

  it('asks nothing of an instance whose root declares neither', async () => {
    const { run, asked } = upgrade(tree({ installed: '0.112.0' }));
    await run;
    expect(asked).toEqual([]);
  });
});

describe('the peers pnpm installed by itself (issue #4027)', () => {
  const SETTINGS = `${SCOPE}mod-settings`;
  const PLATFORM = `${SCOPE}platform`;

  /** One lockfile: `mod-settings` at `version`, asking for `peers` and given `resolved`. */
  function locked(version: string, peers: Record<string, string>, resolved: Record<string, string>): string {
    const table = (entries: Record<string, string>): string =>
      Object.entries(entries).map(([name, value]) => `      '${name}': ${value}\n`).join('');
    const context = Object.entries(resolved).map(([name, at]) => `(${name}@${at})`).join('');
    const libraries = Object.entries(resolved);
    return (
      "lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n\npackages:\n\n" +
      `  '${SETTINGS}@${version}':\n    resolution: {integrity: sha512-x}\n    peerDependencies:\n${table(peers)}\n` +
      libraries.map(([name, at]) => `  '${name}@${at}':\n    resolution: {integrity: sha512-x}\n\n`).join('') +
      `snapshots:\n\n  '${SETTINGS}@${version}${context}':\n    dependencies:\n${table(resolved)}\n` +
      libraries.map(([name, at]) => `  '${name}@${at}': {}\n\n`).join('')
    );
  }

  const peersAt = (peers: Record<string, string>, optional: readonly string[] = []): RegistryPeers => async (name) =>
    name === SETTINGS ? { peers, optional } : { peers: {}, optional: [] };

  function upgrade(t: Tree, peers: Record<string, string>, over: Partial<Parameters<typeof runUpgrade>[0]> = {}) {
    const runner = recorder();
    return {
      ran: runner.ran,
      result: runUpgrade({
        cwd: t.instance,
        version: '0.2.0',
        releaseIndexFile: t.index,
        registry: registry(['0.1.0', '0.2.0']),
        registryPeers: peersAt(peers),
        run: runner.run,
        ...over,
      }),
    };
  }

  it('drops the lockfile entry of one the new release needs newer, and keeps one that will do', async () => {
    const t = tree({ storefront: false });
    const lock = join(t.instance, 'pnpm-lock.yaml');
    write(lock, locked('0.1.0', { 'web-push': '^3', sharp: '^0' }, { 'web-push': '3.6.7', sharp: '0.35.6' }));
    const manifest = read(join(t.instance, 'package.json'));
    const result = await upgrade(t, { 'web-push': '^4', sharp: '^0' }).result;
    expect(read(lock)).not.toContain('web-push@3.6.7');
    expect(read(lock)).toContain('sharp@0.35.6');
    expect(result.lines.join('\n')).toContain(`pnpm-lock.yaml: web-push 3.6.7 → ^4 — what ${SETTINGS} 0.2.0 needs`);
    expect(read(join(t.instance, 'package.json'))).toBe(manifest.replaceAll('0.1.0', '0.2.0'));
  });

  it('drops one inside the same major when the release needs a later version of it', async () => {
    const t = tree({ storefront: false });
    const lock = join(t.instance, 'pnpm-lock.yaml');
    write(lock, locked('0.1.0', { fastify: '^5.9.0' }, { fastify: '5.10.0' }));
    await upgrade(t, { fastify: '^5.11.0' }).result;
    expect(read(lock)).not.toContain('fastify@5.10.0');
  });

  it('refuses a range the instance declares that cannot give it, naming the command; nothing is written', async () => {
    const t = tree({ storefront: false });
    const file = join(t.instance, 'package.json');
    const declared = JSON.parse(read(file)) as { devDependencies: Record<string, string> };
    declared.devDependencies['web-push'] = '^3.0.0';
    write(file, json(declared));
    const before = read(file);
    const { result, ran } = upgrade(t, { 'web-push': '^4' });
    await expect(result).rejects.toThrow(
      `declares web-push as \`^3.0.0\`, and ${SETTINGS} needs \`^4\`. In ${t.instance} run ` +
        '`pnpm pkg set "devDependencies.web-push=^4"`, then `pnpm run upgrade`. Nothing was written.',
    );
    expect(read(file)).toBe(before);
    expect(ran).toEqual([]);
  });

  it.each([
    ['an override in `pnpm-workspace.yaml`', 'pnpm-workspace.yaml', "\noverrides:\n  # ours\n  'web-push': '^3.6.0' # held\n", 'overrides'],
    ['a catalog entry a package uses', 'pnpm-workspace.yaml', '\ncatalog:\n  web-push: ^3.6.0\n', 'catalog'],
    ['a named catalog entry a package uses', 'pnpm-workspace.yaml', '\ncatalogs:\n  push:\n    web-push: ^3.6.0\n', 'catalogs.push'],
    ['an override in `package.json`', 'package.json', { pnpm: { overrides: { 'web-push': '^3.6.0' } } }, 'pnpm.overrides'],
  ] as const)('refuses %s that holds it back, naming the entry', async (_what, name, add, where) => {
    const t = tree({ storefront: false });
    const file = join(t.instance, name);
    const manifest = join(t.instance, 'package.json');
    if (typeof add === 'string') write(file, `${read(file)}${add}`);
    else write(file, json({ ...(JSON.parse(read(file)) as object), ...add }));
    if (where.startsWith('catalog')) {
      const own = JSON.parse(read(manifest)) as { devDependencies: Record<string, string> };
      own.devDependencies['web-push'] = where === 'catalog' ? 'catalog:' : 'catalog:push';
      write(manifest, json(own));
    }
    const { result, ran } = upgrade(t, { 'web-push': '^4' });
    await expect(result).rejects.toThrow(
      `${file} holds web-push at \`^3.6.0\` under \`${where}\`, and ${SETTINGS} needs \`^4\`. Change that entry to \`^4\`, then run \`pnpm run upgrade\`.`,
    );
    expect(ran).toEqual([]);
  });

  describe('an override below the range of a peer the release marks optional', () => {
    const held = (t: Tree): void => {
      const file = join(t.instance, 'pnpm-workspace.yaml');
      write(file, `${read(file)}\noverrides:\n  web-push: ^3.6.0\n`);
    };
    const optional = { registryPeers: peersAt({ 'web-push': '^4', sharp: '^0' }, ['web-push']) };

    it('stops nothing while the instance does not use the library', async () => {
      const t = tree({ storefront: false });
      held(t);
      write(join(t.instance, 'pnpm-lock.yaml'), locked('0.1.0', { 'web-push': '^3' }, { sharp: '0.35.6' }));
      expect((await upgrade(t, {}, optional).result).exitCode).toBe(0);
    });

    it('is refused when a package of the release was given the library', async () => {
      const t = tree({ storefront: false });
      held(t);
      write(join(t.instance, 'pnpm-lock.yaml'), locked('0.1.0', { 'web-push': '^3' }, { 'web-push': '3.6.7' }));
      await expect(upgrade(t, {}, optional).result).rejects.toThrow('holds web-push at `^3.6.0`');
    });

    it('is refused when the instance declares the library', async () => {
      const t = tree({ storefront: false });
      held(t);
      const file = join(t.instance, 'package.json');
      const own = JSON.parse(read(file)) as { devDependencies: Record<string, string> };
      own.devDependencies['web-push'] = '^4';
      write(file, json(own));
      await expect(upgrade(t, {}, optional).result).rejects.toThrow('holds web-push at `^3.6.0`');
    });

    it('is not asked about by `--finish` either, which reads the mark from the lockfile', async () => {
      const t = tree({ installed: '0.2.0', storefront: false });
      held(t);
      const lock = (sharp: string): string =>
        locked('0.2.0', { 'web-push': '^4', sharp: '^1' }, { sharp }).replace(
          "      'sharp': ^1\n", "      'sharp': ^1\n    peerDependenciesMeta:\n      web-push:\n        optional: true\n");
      write(join(t.instance, 'pnpm-lock.yaml'), lock('0.35.6'));
      const ran: string[] = [];
      const result = await runUpgradeFinish({
        cwd: t.instance,
        releaseIndexFile: t.index,
        run: async (step) => {
          ran.push(step.command);
          if (step.id === 'install') write(join(t.instance, 'pnpm-lock.yaml'), lock('1.0.0'));
          return 0;
        },
      });
      expect(result.exitCode).toBe(0);
      expect(ran).toEqual(['pnpm install --no-frozen-lockfile', 'pnpm run setup']);
    });
  });

  describe('a lockfile pnpm 8 or older wrote', () => {
    // Its keys start with `/` and it has no `snapshots:`, so nothing in it can be judged.
    const old = `lockfileVersion: '6.0'\n\npackages:\n\n  /${SETTINGS}@0.2.0(web-push@3.6.7):\n    resolution: {integrity: sha512-x}\n`;
    const says = (file: string): string =>
      `${file} has lockfileVersion 6.0, which pnpm 8 or older writes. It does not say which libraries the packages were given.`;

    it.each(['instance', 'storefront'] as const)('is refused in the %s before anything is written', async (which) => {
      const t = tree();
      const file = join(t[which], 'pnpm-lock.yaml');
      write(file, old);
      const before = read(join(t.instance, 'package.json'));
      const { result, ran } = upgrade(t, {});
      await expect(result).rejects.toThrow(says(file));
      expect(read(join(t.instance, 'package.json'))).toBe(before);
      expect(ran).toEqual([]);
    });

    it('stops `--finish` before the build and the migrations', async () => {
      const t = tree({ installed: '0.2.0', storefront: false });
      const file = join(t.instance, 'pnpm-lock.yaml');
      write(file, old);
      const runner = recorder();
      const result = await runUpgradeFinish({ cwd: t.instance, releaseIndexFile: t.index, run: runner.run });
      expect(result.exitCode).toBe(1);
      expect(result.lines.join('\n')).toContain(says(file));
      expect(runner.ran).toEqual([]);
    });
  });

  it('is not up to date while the install it pruned for has not gone through', async () => {
    const t = tree({ installed: '0.2.0', storefront: false });
    const lock = join(t.instance, 'pnpm-lock.yaml');
    write(lock, locked('0.2.0', { 'web-push': '^4' }, { 'web-push': '3.6.7' }));
    // What pnpm was measured to do when the registry fails: neither file changes.
    write(join(t.instance, 'node_modules/.pnpm/lock.yaml'), read(lock));
    const ran: string[] = [];
    const run = async (step: UpgradeStep): Promise<number> => (ran.push(step.id), step.id === 'install' ? 1 : 0);
    expect((await upgrade(t, {}, { run }).result).exitCode).toBe(1);
    expect(read(lock)).not.toContain('web-push@3.6.7');
    expect((await upgrade(t, {}, { run }).result).exitCode).toBe(1);
    expect(ran).toEqual(['install', 'install']);
  });

  it('says the same of the storefront', async () => {
    const t = tree({ installed: '0.2.0' });
    const lock = join(t.storefront, 'pnpm-lock.yaml');
    write(lock, locked('0.2.0', { react: '^19' }, { react: '18.3.1' }));
    write(join(t.storefront, 'node_modules/.pnpm/lock.yaml'), read(lock));
    const ran: string[] = [];
    const run = async (step: UpgradeStep): Promise<number> => (ran.push(step.id), 1);
    await upgrade(t, {}, { run }).result;
    await upgrade(t, {}, { run }).result;
    expect(ran).toEqual(['storefront-install', 'storefront-install']);
  });

  it('leaves a declared range that is newer than the release needs', async () => {
    const t = tree({ storefront: false });
    const result = await upgrade(t, { react: '^18' }).result;
    expect(result.exitCode).toBe(0);
  });

  it('stops before it writes when the registry does not say what the packages need', async () => {
    const t = tree({ storefront: false });
    const { result } = upgrade(t, {}, { registryPeers: async () => null });
    await expect(result).rejects.toBeInstanceOf(UpgradeHostError);
  });

  it('is not up to date at the target while a peer is too old, and asks no registry for that', async () => {
    const t = tree({ installed: '0.2.0', storefront: false });
    write(join(t.instance, 'pnpm-lock.yaml'), locked('0.2.0', { 'web-push': '^4' }, { 'web-push': '3.6.7' }));
    const { result, ran } = upgrade(t, {}, {
      registryPeers: async () => {
        throw new Error('asked');
      },
    });
    expect((await result).upToDate).toBe(false);
    expect(ran.map((step) => step.id)).toEqual(['install', 'setup']);
  });

  describe('--finish, whoever started the upgrade', () => {
    const stale = locked('0.2.0', { 'web-push': '^4' }, { 'web-push': '3.6.7' });
    const moved = locked('0.2.0', { 'web-push': '^4' }, { 'web-push': '4.0.0' });

    function finish(t: Tree, installs: string) {
      const ran: string[] = [];
      return {
        ran,
        result: runUpgradeFinish({
          cwd: t.instance,
          releaseIndexFile: t.index,
          run: async (step) => {
            ran.push(step.command);
            if (step.id === 'install') write(join(t.instance, 'pnpm-lock.yaml'), installs);
            return 0;
          },
        }),
      };
    }

    it('installs again without the old version, then builds and migrates', async () => {
      const t = tree({ installed: '0.2.0', storefront: false });
      write(join(t.instance, 'pnpm-lock.yaml'), stale);
      const { result, ran } = finish(t, moved);
      expect((await result).exitCode).toBe(0);
      expect(ran).toEqual(['pnpm install --no-frozen-lockfile', 'pnpm run setup']);
    });

    it('stops before the build and the migrations when the old version is still there', async () => {
      const t = tree({ installed: '0.2.0', storefront: false });
      write(join(t.instance, 'pnpm-lock.yaml'), stale);
      const { result, ran } = finish(t, stale);
      const { exitCode, lines } = await result;
      expect(exitCode).toBe(1);
      expect(ran).toEqual(['pnpm install --no-frozen-lockfile']);
      expect(lines.join('\n')).toContain("run `pnpm pkg set \"dependencies.web-push=^4\"`, then `pnpm exec endora upgrade --finish`");
      expect(lines.join('\n')).toContain('the database is as it was');
    });

    it.each([true, false])('owes the install until it goes through (pnpm wrote its own lockfile: %s)', async (own) => {
      const t = tree({ installed: '0.2.0', storefront: false });
      const lock = join(t.instance, 'pnpm-lock.yaml');
      const installedLock = join(t.instance, 'node_modules/.pnpm/lock.yaml');
      write(lock, stale);
      if (own) write(installedLock, stale);
      const ran: string[] = [];
      let registryUp = false;
      const again = () =>
        runUpgradeFinish({
          cwd: t.instance,
          releaseIndexFile: t.index,
          run: async (step) => {
            ran.push(step.command);
            if (step.id !== 'install') return 0;
            if (!registryUp) return 1;
            write(lock, moved);
            if (own) write(installedLock, moved);
            return 0;
          },
        });
      expect((await again()).exitCode).toBe(1);
      expect((await again()).exitCode).toBe(1);
      expect(ran).toEqual(['pnpm install --no-frozen-lockfile', 'pnpm install --no-frozen-lockfile']);
      registryUp = true;
      expect((await again()).exitCode).toBe(0);
      expect(ran.slice(2)).toEqual(['pnpm install --no-frozen-lockfile', 'pnpm run setup']);
    });

    it('judges what is installed, not only what the lockfile asks for', async () => {
      const t = tree({ installed: '0.2.0', storefront: false });
      write(join(t.instance, 'pnpm-lock.yaml'), moved);
      write(join(t.instance, 'node_modules/.pnpm/lock.yaml'), stale);
      const { result, ran } = finish(t, moved);
      // This install answers 0 and changes nothing that is installed.
      expect((await result).exitCode).toBe(1);
      expect(ran).toEqual(['pnpm install --no-frozen-lockfile']);
    });

    it('names an entry that holds the library back instead of a command that would not help', async () => {
      const t = tree({ installed: '0.2.0', storefront: false });
      write(join(t.instance, 'pnpm-lock.yaml'), stale);
      const workspace = join(t.instance, 'pnpm-workspace.yaml');
      write(workspace, `${read(workspace)}\noverrides:\n  'web-push@>=3': 3.6.7\n`);
      const { lines } = await finish(t, stale).result;
      expect(lines.join('\n')).toContain(`${workspace} holds web-push at \`3.6.7\` under \`overrides\``);
      expect(lines.join('\n')).not.toContain('pnpm pkg set');
    });

    it('stops without an install on a range the instance declares too low', async () => {
      const t = tree({ installed: '0.2.0', storefront: false });
      write(join(t.instance, 'pnpm-lock.yaml'), stale);
      const file = join(t.instance, 'package.json');
      write(file, json({ ...(JSON.parse(read(file)) as object), devDependencies: { [PLATFORM]: '0.2.0', 'web-push': '^3' } }));
      const { result, ran } = finish(t, moved);
      expect((await result).exitCode).toBe(1);
      expect(ran).toEqual([]);
    });
  });
});

describe('reaches', () => {
  it('answers whether a range can give a version or a newer one', () => {
    for (const [spec, version, answer] of [
      ['^7.1.0', '7.2.11', true],
      ['^3.0.0', '4.0.0', false],
      ['^4', '4.0.0', true],
      ['~7.1', '7.2.0', false],
      ['5.10.0', '5.11.0', false],
      ['^0.7.0', '0.8.0', false],
      ['^0', '0.8.0', true],
      ['^3 || ^4', '4.0.0', true],
      ['^5', '4.0.0', true],
      ['>=3', '4.0.0', true],
      ['*', '4.0.0', true],
    ] as const) {
      expect(reaches(spec, version), `${spec} ${version}`).toBe(answer);
    }
  });
});

describe('runUpgrade — validate completely, then write (FR-005)', () => {
  it('a release package the target does not publish is a refusal naming every one, and nothing is written', async () => {
    const t = tree();
    const before = read(join(t.instance, 'package.json'));
    const runner = recorder();
    const attempt = runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0'], [`${SCOPE}mod-settings@0.2.0`, `${SCOPE}admin-shell@0.2.0`]),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    await expect(attempt).rejects.toBeInstanceOf(UpgradeInputError);
    await expect(attempt).rejects.toThrow(/admin-shell@0\.2\.0[\s\S]*mod-settings@0\.2\.0/);
    expect(read(join(t.instance, 'package.json'))).toBe(before);
    expect(runner.ran).toEqual([]);
  });

  it('a target nobody published is refused', async () => {
    const t = tree();
    await expect(
      runUpgrade({
        cwd: t.instance,
        version: '0.9.0',
        registry: registry(['0.1.0', '0.2.0']),
        registryPeers: NO_PEERS,
        releaseIndexFile: t.index,
        run: recorder().run,
      }),
    ).rejects.toThrow(/0\.9\.0/);
  });

  it('a downgrade is refused: migrations do not run backwards', async () => {
    const t = tree({ installed: '0.2.0' });
    const before = read(join(t.instance, 'package.json'));
    await expect(
      runUpgrade({
        cwd: t.instance,
        version: '0.1.0',
        registry: registry(['0.1.0', '0.2.0']),
        registryPeers: NO_PEERS,
        releaseIndexFile: t.index,
        run: recorder().run,
      }),
    ).rejects.toThrow(/older than the installed 0\.2\.0/);
    expect(read(join(t.instance, 'package.json'))).toBe(before);
  });

  it('a version that is not one is refused before anything is asked of the registry', async () => {
    const t = tree();
    let asked = 0;
    await expect(
      runUpgrade({
        cwd: t.instance,
        version: '^0.2.0',
        registry: async () => {
          asked += 1;
          return null;
        },
        releaseIndexFile: t.index,
        run: recorder().run,
      }),
    ).rejects.toBeInstanceOf(UpgradeInputError);
    expect(asked).toBe(0);
  });

  it('a named storefront that is not there is refused', async () => {
    const t = tree();
    await expect(
      runUpgrade({
        cwd: t.instance,
        version: '0.2.0',
        storefront: '../nowhere',
        registry: registry(['0.1.0', '0.2.0']),
        registryPeers: NO_PEERS,
        releaseIndexFile: t.index,
        run: recorder().run,
      }),
    ).rejects.toThrow(/nowhere/);
  });

  it('outside an instance is an input it could not read — exit 2', async () => {
    const root = temp();
    await expect(
      runUpgrade({
        cwd: root,
        version: '0.2.0',
        registry: registry(['0.2.0']),
        registryPeers: NO_PEERS,
        releaseIndexFile: releaseIndex(root),
        run: recorder().run,
      }),
    ).rejects.toBeInstanceOf(UpgradeHostError);
  });

  it('an instance whose platform is not installed is told to install first', async () => {
    const t = tree();
    rmSync(join(t.instance, 'node_modules'), { recursive: true, force: true });
    await expect(
      runUpgrade({
        cwd: t.instance,
        version: '0.2.0',
        registry: registry(['0.1.0', '0.2.0']),
        registryPeers: NO_PEERS,
        releaseIndexFile: t.index,
        run: recorder().run,
      }),
    ).rejects.toThrow(/pnpm install/);
  });
});

describe('runUpgrade — `--dry-run` reports and does nothing (FR-008)', () => {
  it('prints every change and every step, writes nothing and runs nothing', async () => {
    const t = tree();
    const before = read(join(t.instance, 'package.json'));
    const lockBefore = read(join(t.instance, 'pnpm-lock.yaml'));
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      dryRun: true,
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.exitCode).toBe(0);
    expect(runner.ran).toEqual([]);
    expect(read(join(t.instance, 'package.json'))).toBe(before);
    expect(read(join(t.instance, 'pnpm-lock.yaml'))).toBe(lockBefore);
    const printed = result.lines.join('\n');
    expect(printed).toContain('dry run');
    expect(printed).toContain(`${SCOPE}contracts 0.1.0 → 0.2.0`);
    expect(printed).toContain(`${SCOPE}platform ^0.1.0 → ^0.2.0`);
    expect(printed).toContain('pnpm exec endora upgrade --finish');
    expect(existsSync(join(t.instance, 'package.json'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// FR-009 — a new instance carries the root script
// ---------------------------------------------------------------------------

function planInput(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    name: 'acme-shop',
    deployment: 'acme-shop',
    scope: SCOPE,
    platformVersion: '1.2.3',
    enginesNode: '>=22.17.0',
    packageManager: 'pnpm@9.15.0',
    modules: [{ id: 'settings', packageName: `${SCOPE}mod-settings`, version: '1.2.3' }],
    adminShellVersion: null,
    adminKitVersion: null,
    adminRanges: new Map(),
    adminPeers: new Map(),
    cliVersion: '1.2.3',
    docsRanges: new Map(),
    declaredRanges: new Map([['typescript', '^5.9.3']]),
    registry: null,
    npmrc: null,
    topology: 'single-host',
    declared: [],
    existingEnv: '',
    generated: new Map(),
    ...overrides,
  };
}

describe('FR-009 — a scaffolded instance declares `upgrade`, and its README names it', () => {
  it('runs the CLI the instance already declares', () => {
    const plan = planInstance(planInput());
    const manifest = JSON.parse(plan.files.find((file) => file.path === 'package.json')!.content) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.scripts['upgrade']).toBe('endora upgrade');
    expect(manifest.devDependencies[`${SCOPE}cli`]).toBeDefined();
    const readme = plan.files.find((file) => file.path === 'README.md')!.content;
    expect(readme).toMatch(/^pnpm run upgrade \[<version>\]\s+# /m);
    // The sentence that sent clients to `pnpm update` is gone (M1, M2): it is
    // named now only as the command that is not the upgrade.
    expect(readme).not.toContain('reaches you through `pnpm update`');
    expect(readme).toContain('is `pnpm run upgrade`, not `pnpm update`');
  });

  it('is absent exactly when the CLI is not on the root path', () => {
    const plan = planInstance(planInput({ modules: [], without: new Set(['admin', 'docs']) }));
    const manifest = JSON.parse(plan.files.find((file) => file.path === 'package.json')!.content) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts['upgrade']).toBeUndefined();
    expect(manifest.scripts['dev:all']).toBeUndefined();
  });
});

/**
 * `specs/190-overlay-full-modules/` T020 (FR-017): the wiring is brought to the installed
 * release's rendering by the CLI that release installed — `upgrade --finish` after the
 * install, and on a second run of an instance already at the target, which is how an
 * instance upgraded by a 0.112.0 CLI (which hands nothing over) gets it.
 */
describe('T020 — the wiring of an instance', () => {
  const WIRED = {
    'backend/src/cli.ts':
      "// Your modules' operator commands. `pnpm run cli --list` shows every one.\n" +
      "import { fileURLToPath } from 'node:url';\n" +
      `import { runCli } from '${SCOPE}platform/cli';\n\n` +
      "await runCli({ deploymentRoot: fileURLToPath(new URL('../..', import.meta.url)) });\n",
  };
  const wire = (instance: string): void => {
    for (const [path, content] of Object.entries(WIRED)) write(join(instance, path), content);
  };

  it('an instance already at the target with 0.112.0 wiring is re-rendered, then set up', async () => {
    const t = tree({ installed: '0.2.0', ranges: '0.2.0' });
    write(join(t.instance, 'pnpm-lock.yaml'), lockfile([`${SCOPE}platform@0.2.0`, `${SCOPE}contracts@0.2.0`]));
    write(join(t.storefront, 'pnpm-lock.yaml'), lockfile([`${SCOPE}contracts@0.2.0`]));
    wire(t.instance);
    const runner = recorder();
    const result = await runUpgrade({
      cwd: t.instance,
      version: '0.2.0',
      registry: registry(['0.1.0', '0.2.0']),
      registryPeers: NO_PEERS,
      releaseIndexFile: t.index,
      run: runner.run,
    });
    expect(result.exitCode).toBe(0);
    expect(read(join(t.instance, 'backend/src/cli.ts'))).toContain('deploymentSourceRoot');
    expect(runner.ran.map((step) => [step.id, step.argv.join(' ')])).toEqual([['setup', 'run setup']]);
    expect(result.lines.join('\n')).toContain('backend/src/cli.ts');
  });

  it('`upgrade --finish` re-renders and runs setup; an edited file is reported, not written', async () => {
    const t = tree({ installed: '0.2.0', ranges: '0.2.0' });
    wire(t.instance);
    write(join(t.instance, 'backend/src/index.ts'), '// my own entry point\n');
    const runner = recorder();
    const result = await runUpgradeFinish({ cwd: t.instance, run: runner.run });
    expect(result.exitCode).toBe(0);
    expect(read(join(t.instance, 'backend/src/index.ts'))).toBe('// my own entry point\n');
    expect(read(join(t.instance, 'backend/src/cli.ts'))).toContain('deploymentSourceRoot');
    const printed = result.lines.join('\n');
    expect(printed).toContain('backend/src/index.ts');
    expect(printed).toContain('re-apply');
    // The release's own upgrade-notes page, not the hub the notes left.
    expect(printed).toContain('https://docs.commerce.endora.software/upgrading-an-instance/0.113.0/#after-0-113-0-steps');
    expect(runner.ran.map((step) => step.id)).toEqual(['setup']);
  });

  it('a file written because it was absent says so; one it re-renders says that', async () => {
    const t = tree({ installed: '0.2.0', ranges: '0.2.0' });
    wire(t.instance);
    const runner = recorder();
    const result = await runUpgradeFinish({ cwd: t.instance, run: runner.run });
    expect(result.exitCode).toBe(0);
    const printed = result.lines.join('\n');
    expect(printed).toContain('.dockerignore: written — there was none');
    expect(printed).not.toContain(".dockerignore: brought to this release's rendering");
    expect(printed).toContain("backend/src/cli.ts: brought to this release's rendering");
  });

  it('an existing .dockerignore is left as it is and not reported', async () => {
    const t = tree({ installed: '0.2.0', ranges: '0.2.0' });
    wire(t.instance);
    write(join(t.instance, '.dockerignore'), 'node_modules\n');
    const runner = recorder();
    const result = await runUpgradeFinish({ cwd: t.instance, run: runner.run });
    expect(result.exitCode).toBe(0);
    expect(read(join(t.instance, '.dockerignore'))).toBe('node_modules\n');
    expect(result.lines.join('\n')).not.toContain('.dockerignore');
  });
});

