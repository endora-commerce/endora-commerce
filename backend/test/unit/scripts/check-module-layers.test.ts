import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  checkModuleLayers,
  describeModuleLayersPackage,
  importSitesOf,
  judgedLayersDeclared,
} from '../../../scripts/check-module-layers.js';
import {
  createModuleLayersFixture,
  findingsOf,
  moduleLayersOver,
} from '../../helpers/module-layers-fixture.js';

/**
 * Companion test for `check-module-layers` (issue #2745;
 * `specs/conventions/module-composition.md` § *Backend, admin and the neutral
 * layers*).
 *
 * Every case builds a module package **on disk** and runs the description that
 * reads it and then the rule — the top of the analysis. The inventory's red
 * proofs call the same builder.
 */

describe('check-module-layers — the control', () => {
  it('reads the compliant package, judges its three layers and finds nothing', () => {
    const fixture = createModuleLayersFixture();
    try {
      const pkg = describeModuleLayersPackage(fixture.dir)!;
      const result = checkModuleLayers([pkg]);
      expect(findingsOf(result)).toEqual([]);
      // Read, not skipped: admin and backend cross through the neutral layer.
      expect([...result.layersRead].sort()).toEqual([
        '@acme/mod-crm admin',
        '@acme/mod-crm backend',
        '@acme/mod-crm document',
      ]);
      expect([...judgedLayersDeclared(pkg)].sort()).toEqual([...result.layersRead].sort());
      expect(result.filesRead).toBe(pkg.files.length);
      expect(result.sitesJudged).toBeGreaterThanOrEqual(10);
    } finally {
      fixture.cleanup();
    }
  });

  it('maps each subpath to its layer through the package’s own exports and build layout', () => {
    const fixture = createModuleLayersFixture();
    try {
      const pkg = describeModuleLayersPackage(fixture.dir)!;
      expect(Object.fromEntries(pkg.subpathLayers)).toEqual({
        '.': '',
        './backend': 'backend',
        './admin': 'admin',
        './document': 'document',
      });
      expect(pkg.sourceRoot).toBe(join(fixture.dir, 'src'));
    } finally {
      fixture.cleanup();
    }
  });

  it('answers null for a directory that is not a module package', () => {
    const dir = mkdtempSync(join(tmpdir(), 'module-layers-none-'));
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }));
      expect(describeModuleLayersPackage(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-module-layers — the admin side importing the backend', () => {
  it.each([
    ['a relative import', "import { registerModule } from '../backend/index.js';\nexport const x = registerModule;\n"],
    ['an import type', "import type { registerModule } from '../backend/index.js';\nexport type X = typeof registerModule;\n"],
    ['a re-export', "export { registerModule } from '../backend/index.js';\n"],
    ['a dynamic import', "export const load = () => import('../backend/index.js');\n"],
    ['an import() type', "export type X = typeof import('../backend/index.js');\n"],
    ['the package’s own name', "import { registerModule } from '@acme/mod-crm/backend';\nexport const x = registerModule;\n"],
    ['a deep path below the package’s own name', "import { seedDemo } from '@acme/mod-crm/backend/demo.js';\nexport const x = seedDemo;\n"],
  ])('refuses %s', (_label, source) => {
    expect(findingsOf(moduleLayersOver({ 'src/admin/extra.ts': source }))).toEqual([
      expect.stringMatching(/^admin-imports-backend /),
    ]);
  });

  it('refuses it from a test file, and a vi.mock path counts', () => {
    const result = moduleLayersOver({
      'src/admin/extra.test.ts':
        "import { it, vi } from 'vitest';\n" +
        "vi.mock('../backend/demo.js');\n" +
        "it('mocks', () => undefined);\n",
    });
    expect(findingsOf(result)).toEqual(['admin-imports-backend ../backend/demo.js']);
  });

  it('refuses it from `src/admin-ui/`, which is on the admin side', () => {
    expect(
      findingsOf(
        moduleLayersOver({ 'src/admin-ui/Widget.tsx': "import { seedDemo } from '../backend/demo.js';\nexport const x = seedDemo;\n" }),
      ),
    ).toEqual(['admin-imports-backend ../backend/demo.js']);
  });
});

describe('check-module-layers — the backend importing the admin side', () => {
  it.each([
    ['a relative import', "import { contributions } from '../admin/index.js';\nexport const x = contributions;\n"],
    ['the package’s own name', "import { contributions } from '@acme/mod-crm/admin';\nexport const x = contributions;\n"],
    ['`src/admin-ui/`', "import { Widget } from '../admin-ui/Widget.js';\nexport const x = Widget;\n"],
  ])('refuses %s', (_label, source) => {
    expect(findingsOf(moduleLayersOver({ 'src/admin-ui/Widget.tsx': 'export const Widget = 1;\n', 'src/backend/extra.ts': source }))).toEqual([
      expect.stringMatching(/^backend-imports-admin /),
    ]);
  });

  it('refuses it from a backend test that only compares two copies', () => {
    const result = moduleLayersOver({
      'src/admin/lib/draft.ts': "export const RESERVED = 'extensions';\n",
      'src/backend/reserved.test.ts':
        "import { expect, it } from 'vitest';\n" +
        "import { RESERVED } from '../admin/lib/draft.js';\n" +
        "it('agrees', () => expect(RESERVED).toBe('extensions'));\n",
    });
    expect(findingsOf(result)).toEqual(['backend-imports-admin ../admin/lib/draft.js']);
  });
});

describe('check-module-layers — the neutral layers', () => {
  it('passes a crossing that goes through the neutral layer, by relative path and by package name', () => {
    // The compliant package already does both; this pins that the two reads count as judged.
    const result = moduleLayersOver();
    expect(findingsOf(result)).toEqual([]);
    expect(result.layersRead.has('@acme/mod-crm document')).toBe(true);
  });

  it.each([
    ['`node:fs`', "import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n", 'node:fs'],
    ['a bare Node built-in', "import { join } from 'path';\nexport const x = join;\n", 'path'],
    ['a DOM-only module', "import { createRoot } from 'react-dom/client';\nexport const x = createRoot;\n", 'react-dom/client'],
    ['React', "import { useState } from 'react';\nexport const x = useState;\n", 'react'],
    ['the platform', "import type { ModuleContext } from '@endora-commerce/platform/kernel';\nexport type X = ModuleContext;\n", '@endora-commerce/platform/kernel'],
    ['the backend layer', "import { seedDemo } from '../backend/demo.js';\nexport const x = seedDemo;\n", '../backend/demo.js'],
    ['the admin layer', "export { contributions } from '../admin/index.js';\n", '../admin/index.js'],
    ['the manifest, which lazily imports the backend', "import { manifest } from '../manifest.js';\nexport const x = manifest;\n", '../manifest.js'],
    ['a file outside the package', "import { x } from '../../../other/src/x.js';\nexport const y = x;\n", '../../../other/src/x.js'],
    ['vitest, outside a test file', "import { expect } from 'vitest';\nexport const x = expect;\n", 'vitest'],
  ])('refuses %s', (_label, source, specifier) => {
    expect(findingsOf(moduleLayersOver({ 'src/document/extra.ts': source }))).toEqual([
      `neutral-layer-import ${specifier}`,
    ]);
  });

  it('judges `src/neutral/` by the same rule, and admits a neutral layer importing another', () => {
    expect(
      findingsOf(
        moduleLayersOver({
          'src/neutral/format.ts':
            "import { TITLE } from '../document/texts.js';\nimport { writeFileSync } from 'node:fs';\nexport const x = [TITLE, writeFileSync];\n",
        }),
      ),
    ).toEqual(['neutral-layer-import node:fs']);
  });

  it('refuses a computed specifier in a neutral layer', () => {
    expect(
      findingsOf(moduleLayersOver({ 'src/document/extra.ts': "const name = 'node:fs';\nexport const load = () => import(name);\n" })),
    ).toEqual(['computed-specifier null']);
  });

  it('counts a computed specifier in an admin or backend file without refusing it', () => {
    const result = moduleLayersOver({
      'src/admin/extra.test.ts': "export const load = () => import(String('node:fs'));\n",
    });
    expect(findingsOf(result)).toEqual([]);
    expect(result.computedUnjudged).toBe(1);
  });

  it('leaves the e-mail layer’s import set to check:block-renderers, and lets both sides read it', () => {
    const result = moduleLayersOver({
      'src/email/index.ts':
        "import { escapeHtml } from '@endora-commerce/email-components/render/escape-html';\nexport const emailBlocks = { x: escapeHtml };\n",
      'src/backend/mail.ts': "import { emailBlocks } from '../email/index.js';\nexport const x = emailBlocks;\n",
      'src/admin/mail.ts': "import { emailBlocks } from '../email/index.js';\nexport const x = emailBlocks;\n",
    });
    expect(findingsOf(result)).toEqual([]);
  });
});

describe('importSitesOf — every shape that makes a program edge', () => {
  it('reads each one, and a computed one as null', () => {
    const source =
      "import a from './a.js';\n" +
      "import type { B } from './b.js';\n" +
      "export * from './c.js';\n" +
      "import d = require('./d.js');\n" +
      "export type E = typeof import('./e.js');\n" +
      "const f = await import('./f.js');\n" +
      "const g = require('./g.js');\n" +
      "vi.mock('./h.js');\n" +
      "vi.importActual('./i.js');\n" +
      'const j = await import(name);\n' +
      "vi.mock(import('./k.js'));\n";
    expect(importSitesOf(source, 'x.ts').map((site) => site.specifier)).toEqual([
      './a.js',
      './b.js',
      './c.js',
      './d.js',
      './e.js',
      './f.js',
      './g.js',
      './h.js',
      './i.js',
      null,
      './k.js',
    ]);
  });

  it('reads nothing out of a comment or a string', () => {
    expect(importSitesOf("// import x from '../backend/a.js';\nexport const s = \"import('../backend/b.js')\";\n", 'x.ts')).toEqual([]);
  });
});

describe('describeModuleLayersPackage — a published package with no build layout', () => {
  it('reads its layers where its root target points', () => {
    const dir = mkdtempSync(join(tmpdir(), 'module-layers-dist-'));
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: '@acme/mod-x',
          version: '1.0.0',
          endora: { type: 'module', id: 'x' },
          exports: { '.': './dist/manifest.js', './admin': './dist/admin/index.js', './backend': './dist/backend/index.js' },
        }),
      );
      mkdirSync(join(dir, 'dist', 'admin'), { recursive: true });
      mkdirSync(join(dir, 'dist', 'backend'), { recursive: true });
      writeFileSync(join(dir, 'dist', 'manifest.js'), 'export const manifest = {};\n');
      writeFileSync(join(dir, 'dist', 'backend', 'index.js'), 'export const b = 1;\n');
      writeFileSync(join(dir, 'dist', 'admin', 'index.js'), "export { b } from '../backend/index.js';\n");
      const pkg = describeModuleLayersPackage(dir)!;
      expect(pkg.sourceRoot).toBe(join(dir, 'dist'));
      expect(findingsOf(checkModuleLayers([pkg]))).toEqual(['admin-imports-backend ../backend/index.js']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
