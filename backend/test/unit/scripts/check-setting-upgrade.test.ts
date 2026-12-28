/**
 * Companion test of `check-setting-upgrade` (issue #3482): a shop on the last
 * release has to start on this tree.
 *
 * What the check reports is held to what the boot refuses in
 * `test/unit/settings/manifest-reconciler.test.ts`, over the same cases.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { compareSettingSurfaces } from '../../../scripts/lib/setting-upgrade.js';
import {
  createSettingCheckout,
  declaring,
  SETTING_UPGRADE_CASES,
  settingUpgradeFindings,
  type SettingCheckout,
} from '../../helpers/setting-upgrade-fixture.js';

const BACKEND = fileURLToPath(new URL('../../../', import.meta.url));
const TIMEOUT = 60_000;

let checkout: SettingCheckout | undefined;
afterEach(() => {
  checkout?.dispose();
  checkout = undefined;
});

function run(target: SettingCheckout, ...args: string[]): { status: number | null; output: string } {
  const result = spawnSync(
    'pnpm',
    ['exec', 'tsx', 'scripts/check-setting-upgrade.ts', '--root', target.root, ...args],
    { cwd: BACKEND, encoding: 'utf8' },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** A checkout whose first commit is release v0.1.0 and whose working tree is `head`. */
function released(base: Parameters<typeof createSettingCheckout>[0]): SettingCheckout {
  const target = createSettingCheckout(base);
  checkout = target;
  target.git('init', '--quiet');
  target.git('add', '-A');
  target.git('commit', '--quiet', '-m', 'release');
  target.git('tag', 'v0.1.0');
  return target;
}

describe('check-setting-upgrade — what it reports', () => {
  for (const { name, base, head, expected } of SETTING_UPGRADE_CASES) {
    it(`${expected ?? 'nothing'}: ${name}`, () => {
      const findings = compareSettingSurfaces(base, head);
      expect(findings.map((finding) => finding.kind)).toEqual(expected === null ? [] : [expected]);
    });
  }

  it('names the value to add and the module to add it to', () => {
    const [finding] = compareSettingSurfaces(declaring(), declaring({ defaultValue: '' }));
    expect(finding?.subject).toBe('probe.zone');
    expect(finding?.message).toContain('"Europe/Warsaw"');
    expect(finding?.message).toContain('`previousDefaultValues` in the manifest of `probe`');
  });

  it('refuses to forget a default the last release still accepted', () => {
    // A shop that skipped the last release holds the older value.
    const base = declaring({ defaultValue: 'B', previousDefaultValues: ['A'] });
    const kinds = (previousDefaultValues: string[]): string[] =>
      compareSettingSurfaces(base, declaring({ defaultValue: 'C', previousDefaultValues })).map(({ kind }) => kind);
    expect(kinds(['B'])).toEqual(['default-changed-without-previous']);
    expect(kinds(['A', 'B'])).toEqual([]);
  });

  it('reads declarations by evaluating them, in the tree they belong to', () => {
    expect(settingUpgradeFindings(declaring(), declaring({ defaultValue: '' }))).toHaveLength(1);
    expect(settingUpgradeFindings(declaring(), declaring())).toEqual([]);
  }, TIMEOUT);
});

describe('check-setting-upgrade — over a checkout with a release tag', () => {
  it('exits 1 on a default the release does not know, and 0 once it is named', () => {
    const target = released(declaring());
    target.declare(declaring({ defaultValue: '' }));
    const refused = run(target);
    expect(refused.status, refused.output).toBe(1);
    expect(refused.output).toContain('[default-changed-without-previous] probe.zone');
    expect(refused.output).toContain('base=v0.1.0');

    target.declare(declaring({ defaultValue: '', previousDefaultValues: ['Europe/Warsaw'] }));
    const passed = run(target);
    expect(passed.status, passed.output).toBe(0);
    expect(passed.output).toContain('read: files=1 sites=1 sources=manifest-index:1/1');
    expect(passed.output).toContain('violations=0');
  }, TIMEOUT);

  it('follows a change through its release: the pull request, the new tag and the next change', () => {
    const target = released(declaring());
    // The release pull request, before its tag exists: still against v0.1.0.
    target.declare(declaring({ defaultValue: '', previousDefaultValues: ['Europe/Warsaw'] }));
    target.write('package.json', JSON.stringify({ type: 'module', version: '0.2.0' }));
    target.git('add', '-A');
    target.git('commit', '--quiet', '-m', 'release 0.2.0');
    const before = run(target);
    expect(before.status, before.output).toBe(0);
    expect(before.output).toContain('base=v0.1.0');

    // The first run after the tag: the last release is this very tree.
    target.git('tag', 'v0.2.0');
    const tagged = run(target);
    expect(tagged.status, tagged.output).toBe(0);
    expect(tagged.output).toContain('base=v0.2.0');
    expect(tagged.output).toContain('base-settings=1 violations=0');

    // The next change may not forget what v0.2.0 still accepted.
    target.declare(declaring({ defaultValue: '' }));
    const next = run(target);
    expect(next.status, next.output).toBe(1);
    expect(next.output).toContain('"Europe/Warsaw"');
  }, TIMEOUT);

  it('passes over a pre-release tag', () => {
    const target = released(declaring());
    target.git('commit', '--quiet', '--allow-empty', '-m', 'candidate');
    target.git('tag', 'v0.2.0-rc.1');
    const result = run(target);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('base=v0.1.0');
  }, TIMEOUT);

  it('reads the settings a module declares beside its manifest', () => {
    const activity = (defaultValue: number): string =>
      `export const recentActivity = { settings: [${JSON.stringify({ code: 'probe.days', name: 'Days', valueType: 'number', defaultValue })}] };\n`;
    const manifestOf = (defaultValue: number): string =>
      `export const manifest = { id: 'probe', settings: ${JSON.stringify(declaring()[0])} };\n${activity(defaultValue)}`;
    const target = createSettingCheckout(declaring());
    checkout = target;
    target.write('packages/modules/probe/src/manifest.ts', manifestOf(7));
    target.git('init', '--quiet');
    target.git('add', '-A');
    target.git('commit', '--quiet', '-m', 'release');
    target.git('tag', 'v0.1.0');
    target.write('packages/modules/probe/src/manifest.ts', manifestOf(14));
    const result = run(target);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain('probe.days');
  }, TIMEOUT);
});

describe('check-setting-upgrade — it never passes over what it did not read', () => {
  it('exits 2 without a release tag, as in a shallow clone', () => {
    const target = released(declaring());
    target.git('tag', '-d', 'v0.1.0');
    const result = run(target);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain('no `v*` release tag is reachable from HEAD');
    expect(result.output).toContain('`--base`');
  }, TIMEOUT);

  it('measures against `--base` in a shallow clone, which has no tag', () => {
    const target = released(declaring());
    const clone = join(target.root, 'shallow');
    target.git('clone', '--quiet', '--depth', '1', '--no-tags', `file://${target.root}`, clone);
    const result = run({ ...target, root: clone }, '--base', 'HEAD');
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('read: files=1 sites=1 sources=manifest-index:1/1');
    expect(run({ ...target, root: clone }).status).toBe(2);
  }, TIMEOUT);

  it('exits 2 on a manifest that takes a value from a package outside its tree', () => {
    const target = released(declaring());
    // Installed here and not part of the tree, as `@endora-commerce/platform` is for a release.
    const outside = createSettingCheckout(declaring());
    try {
      outside.write('package.json', JSON.stringify({ name: '@endora-commerce/platform', type: 'module', exports: './index.js' }));
      outside.write('index.js', 'export const value = 1;\n');
      mkdirSync(join(target.root, 'node_modules/@endora-commerce'), { recursive: true });
      symlinkSync(outside.root, join(target.root, 'node_modules/@endora-commerce/platform'));
      const manifest = `export const manifest = { id: 'probe', settings: ${JSON.stringify(declaring()[0])} };\n`;
      const path = 'packages/modules/probe/src/manifest.ts';
      target.write(path, `import type { value } from '@endora-commerce/platform';\nexport type V = typeof value;\n${manifest}`);
      const typed = run(target);
      expect(typed.status, typed.output).toBe(0);
      target.write(path, `import { value } from '@endora-commerce/platform';\nvoid value;\n${manifest}`);
      const result = run(target);
      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain('a value is imported from `@endora-commerce/platform`');
    } finally {
      outside.dispose();
    }
  }, TIMEOUT);

  it('exits 2, not 1, on an error nobody foresaw', () => {
    const target = released(declaring());
    target.write('packages/modules/probe/package.json', 'not JSON');
    const result = run(target);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain('it failed:');
  }, TIMEOUT);

  it('exits 2 on a registered module whose manifest is not there', () => {
    const target = released(declaring());
    target.write(
      'backend/src/manifest-index.generated.ts',
      "import { manifest as manifest0 } from '@endora-commerce/mod-probe';\n" +
        "import { manifest as manifest1 } from '@endora-commerce/mod-gone';\n",
    );
    const result = run(target);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain('produced none for 1 of the 2 registered modules');
    expect(result.output).toContain('@endora-commerce/mod-gone');
  }, TIMEOUT);

  it('exits 2 on an index that registers nothing', () => {
    const target = released(declaring());
    target.write('backend/src/manifest-index.generated.ts', '');
    const result = run(target);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain('the manifest index registers no module');
  }, TIMEOUT);

  it('exits 2 on a manifest that does not evaluate, and names it', () => {
    const target = released(declaring());
    target.write('packages/modules/probe/src/manifest.ts', "import './gone.js';\nexport const manifest = {};\n");
    const result = run(target);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain('packages/modules/probe/src/manifest.ts');
  }, TIMEOUT);

  it('exits 2 on a release that holds no manifest to read', () => {
    const target = released(declaring());
    target.git('rm', '--quiet', '--cached', 'packages/modules/probe/src/manifest.ts');
    target.git('commit', '--quiet', '-m', 'release without its manifest');
    target.git('tag', 'v0.2.0');
    const result = run(target);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain('@endora-commerce/mod-probe');
  }, TIMEOUT);

  it('exits 2 on `--base` with no value or one that does not resolve', () => {
    const target = released(declaring());
    expect(run(target, '--base').status).toBe(2);
    const missing = run(target, '--base', 'v9.9.9');
    expect(missing.status, missing.output).toBe(2);
    expect(missing.output).toContain('`--base v9.9.9` does not resolve to a commit');
  }, TIMEOUT);
});
