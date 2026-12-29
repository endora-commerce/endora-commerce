import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  checkModuleLayers,
  describeModuleLayersPackage,
  type ModuleLayersFinding,
  type ModuleLayersResult,
} from '@endora-commerce/cli/rules/module-layers.js';

/**
 * A module package on disk with a backend, an admin and a neutral layer — the
 * fixture `check:module-layers`' red proofs and its companion test both build
 * (issue #2745).
 *
 * One builder, two callers, in the idiom `block-renderers-fixture.ts`
 * established: two builders over one population are two answers waiting to
 * disagree. It writes the files a real package holds — `package.json`,
 * `tsconfig.build.json`, a manifest and the layers — so a proof enters at the
 * top of the analysis: the description that reads the package off disk, then
 * the rule over what it read (issue #130).
 */

export const FIXTURE_PACKAGE_NAME = '@acme/mod-crm';

/**
 * The compliant package. Admin and backend both read the neutral `document`
 * layer, which reads `@endora-commerce/contracts` and the package's own bundle.
 */
export const COMPLIANT_FILES: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({
    name: FIXTURE_PACKAGE_NAME,
    version: '1.0.0',
    type: 'module',
    endora: { type: 'module', id: 'crm' },
    exports: {
      '.': './dist/manifest.js',
      './backend': './dist/backend/index.js',
      './admin': './dist/admin/index.js',
      './document': './dist/document/index.js',
    },
  }),
  'tsconfig.build.json': JSON.stringify({
    compilerOptions: { rootDir: './src', outDir: './dist' },
  }),
  'i18n/en.json': '{ "crm.title": "Opportunities" }\n',
  'src/manifest.ts':
    "export const manifest = { id: 'crm' };\n" +
    "export const seed = async () => (await import('./backend/demo.js')).seedDemo();\n",
  'src/document/index.ts':
    "import type { Money } from '@endora-commerce/contracts';\n" +
    "import en from '../../i18n/en.json' with { type: 'json' };\n" +
    "export { TITLE } from './texts.js';\n" +
    'export type Total = Money;\n' +
    'export const BUNDLE = en;\n',
  'src/document/texts.ts': "export const TITLE = 'Opportunities';\n",
  'src/document/texts.test.ts':
    "import { expect, it } from 'vitest';\n" +
    "import { TITLE } from './texts.js';\n" +
    "it('names the title', () => expect(TITLE).toBe('Opportunities'));\n",
  'src/backend/index.ts':
    "import { TITLE } from '../document/index.js';\n" +
    "import { readFileSync } from 'node:fs';\n" +
    'export function registerModule(): string { return TITLE + String(readFileSync.length); }\n',
  'src/backend/demo.ts': 'export async function seedDemo(): Promise<void> {}\n',
  'src/backend/index.test.ts':
    "import { expect, it, vi } from 'vitest';\n" +
    "import { manifest } from '../manifest.js';\n" +
    "vi.mock('./demo.js');\n" +
    "it('reads the manifest', () => expect(manifest.id).toBe('crm'));\n",
  'src/admin/index.ts':
    "import { TITLE } from '@acme/mod-crm/document';\n" +
    "export const contributions = { routes: [{ path: '/crm', title: TITLE, component: () => import('./page.js') }] };\n",
  'src/admin/page.tsx': "export default function Page() { return <h1>crm</h1>; }\n",
  'src/admin/index.test.ts':
    "import { expect, it } from 'vitest';\n" +
    "import { manifest } from '../manifest.js';\n" +
    "import { contributions } from './index.js';\n" +
    "it('declares a route', () => expect(contributions.routes.length + manifest.id.length).toBe(4));\n",
};

export interface ModuleLayersFixture {
  readonly dir: string;
  readonly cleanup: () => void;
}

/** The compliant package with `overrides` applied — `null` deletes a file. */
export function createModuleLayersFixture(
  overrides: Readonly<Record<string, string | null>> = {},
): ModuleLayersFixture {
  const dir = mkdtempSync(join(tmpdir(), 'module-layers-'));
  for (const [path, content] of Object.entries({ ...COMPLIANT_FILES, ...overrides })) {
    if (content === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, 'utf8');
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Describe the fixture off disk and run the rule over it — the top of the analysis. */
export function moduleLayersOver(
  overrides: Readonly<Record<string, string | null>> = {},
): ModuleLayersResult {
  const fixture = createModuleLayersFixture(overrides);
  try {
    const pkg = describeModuleLayersPackage(fixture.dir);
    if (pkg === null) throw new Error('the fixture was not read as a module package');
    return checkModuleLayers([pkg]);
  } finally {
    fixture.cleanup();
  }
}

/** The findings of one run, as `kind specifier`. */
export function findingsOf(result: ModuleLayersResult): string[] {
  return result.findings.map((finding: ModuleLayersFinding) => `${finding.kind} ${String(finding.specifier)}`);
}
