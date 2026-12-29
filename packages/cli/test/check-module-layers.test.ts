/**
 * `check:module-layers` in **package scope** — what `endora check` answers
 * about one module package's admin, backend and neutral layers (issue #2745).
 *
 * The rule's own shapes — every specifier spelling, every neutral refusal — are
 * held by the repository host's companion test and by the inventory's red
 * proofs. What is new here is the **host**: the verdict a third-party author
 * reads. Each fixture is a package on disk resolved through the real
 * `PackageLayout`, so the fixture enters where a run does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { estateEntry } from '../src/check/estate.js';
import { PACKAGE_HOSTS } from '../src/check/hosts.js';
import { resolvePackageLayout } from '../src/check/layout.js';
import type { RuleResult } from '../src/check/run.js';

const ID = 'check:module-layers';
const scratch: string[] = [];

afterEach(() => {
  while (scratch.length > 0) rmSync(scratch.pop()!, { recursive: true, force: true });
});

function packageJson(exportsMap: Readonly<Record<string, string>>): string {
  return JSON.stringify({
    name: '@acme/mod-crm',
    version: '1.0.0',
    type: 'module',
    endora: { type: 'module', id: 'crm' },
    exports: exportsMap,
  });
}

const GREEN: Readonly<Record<string, string>> = {
  'package.json': packageJson({
    '.': './dist/manifest.js',
    './backend': './dist/backend/index.js',
    './admin': './dist/admin/index.js',
    './document': './dist/document/index.js',
  }),
  'tsconfig.build.json': JSON.stringify({ compilerOptions: { rootDir: './src', outDir: './dist' } }),
  'src/manifest.ts': "export const manifest = { id: 'crm' };\n",
  'src/document/index.ts': "export const TITLE = 'Opportunities';\n",
  'src/backend/index.ts': "import { TITLE } from '../document/index.js';\nexport function registerModule(): string { return TITLE; }\n",
  'src/admin/index.ts': "import { TITLE } from '@acme/mod-crm/document';\nexport const contributions = { title: TITLE };\n",
};

function run(overrides: Readonly<Record<string, string | null>> = {}): RuleResult {
  const dir = mkdtempSync(join(tmpdir(), 'endora-check-layers-'));
  scratch.push(dir);
  for (const [path, content] of Object.entries({ ...GREEN, ...overrides })) {
    if (content === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, 'utf8');
  }
  return PACKAGE_HOSTS.get(ID)!(resolvePackageLayout(dir));
}

const kinds = (result: RuleResult): string[] =>
  result.findings.map((finding) => finding.message.split(':')[0]!).sort();

describe('the estate entry', () => {
  it('is a built, Tier A package rule', () => {
    const entry = estateEntry(ID)!;
    expect(entry.scope).toBe('package');
    expect(entry.host).toBe('built');
    expect(entry.tier).toBe('A');
    expect(PACKAGE_HOSTS.has(ID)).toBe(true);
  });
});

describe('the package host', () => {
  it('runs clean over a package whose layers cross only through the neutral one', () => {
    const result = run();
    expect(result.verdict).toBe('ran');
    expect(result.findings).toEqual([]);
    expect(result.readSize).toMatchObject({
      prefix: '[module-layers]',
      coverage: [{ source: 'package-exports', expected: 3, covered: 3 }],
    });
  });

  it('refuses an admin file importing the backend', () => {
    const result = run({ 'src/admin/extra.ts': "export { registerModule } from '../backend/index.js';\n" });
    expect(result.verdict).toBe('ran');
    expect(kinds(result)).toEqual(['admin-imports-backend']);
  });

  it('refuses a backend test importing the admin layer', () => {
    const result = run({
      'src/backend/index.test.ts': "import { contributions } from '../admin/index.js';\nexport const x = contributions;\n",
    });
    expect(kinds(result)).toEqual(['backend-imports-admin']);
  });

  it('refuses a neutral file importing a Node built-in', () => {
    const result = run({ 'src/document/io.ts': "import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n" });
    expect(kinds(result)).toEqual(['neutral-layer-import']);
  });

  it('is not applicable to a package publishing no admin, backend or neutral layer', () => {
    const result = run({
      'package.json': packageJson({ '.': './dist/manifest.js' }),
      'src/backend/index.ts': null,
      'src/admin/index.ts': null,
      'src/document/index.ts': null,
    });
    expect(result.verdict).toBe('not-applicable');
    expect(result.explanation).toContain('admin, a backend or a neutral layer');
  });

  it('is unreadable when a published layer has no source the walk could read', () => {
    const result = run({ 'src/admin/index.ts': null });
    expect(result.verdict).toBe('unreadable');
  });
});
