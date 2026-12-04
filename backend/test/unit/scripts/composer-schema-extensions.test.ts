import { describe, expect, it } from 'vitest';

import {
  assertNoSchemaExtensionDeclarations,
  coreSources,
  mergeSources,
  packageSources,
} from '../../../scripts/generate-composer.js';
import type { ModulePackage } from '../../../scripts/lib/module-packages.js';

/**
 * `specs/178-extensible-columns/` FR-008, FR-064 (tasks.md T011).
 *
 * Declared extension columns are an **installed** package's mechanism, and an
 * overlay module's since D-297 (OR-3): a first-party workspace module owns its
 * tables or ships a side table. So the composer, which walks every workspace
 * source, refuses a declaration anywhere but under `apps/` — by the call and by
 * the export, read off the syntax tree so a comment quoting either does not
 * trip it.
 */

const workspaceModule: ModulePackage = {
  moduleId: 'acme_erp',
  name: '@endora-commerce/mod-acme-erp',
  dir: '/repo/packages/modules/acme_erp',
  exports: new Map([
    ['.', './dist/manifest.js'],
    ['./backend', './dist/backend/index.js'],
  ]),
  emit: null,
};

const DECLARATION = [
  "import { defineColumnExtension } from '@endora-commerce/platform/kernel';",
  'export const acmeOrganizationColumns = defineColumnExtension({',
  "  host: 'organizations', module: 'acme_erp',",
  "  columns: { erpCode: { type: 'text', nullable: true } },",
  '});',
].join('\n');

describe('assertNoSchemaExtensionDeclarations', () => {
  it('refuses a defineColumnExtension call in a workspace module package', () => {
    expect(() =>
      assertNoSchemaExtensionDeclarations(
        packageSources(workspaceModule, { 'src/backend/columns.ts': DECLARATION }),
      ),
    ).toThrow(/workspace module package.*acme_erp/s);
  });

  it('refuses a schemaExtensions export in a workspace module package', () => {
    expect(() =>
      assertNoSchemaExtensionDeclarations(
        packageSources(workspaceModule, {
          'src/backend/index.ts': "import { x } from './x.js';\nexport const schemaExtensions = [x];\n",
        }),
      ),
    ).toThrow(/schemaExtensions/);
  });

  it('passes a declaration in an overlay module — read at runtime, validated there (OR-3)', () => {
    // `specs/190-overlay-full-modules/` contract `overlay-schema-discovery.md` §5:
    // an overlay module declares extension columns as an installed package does,
    // and the platform holds them to V9 – V11 when it reads the overlay.
    expect(() =>
      assertNoSchemaExtensionDeclarations(
        coreSources({
          'apps/example/modules/example_overlay/backend.ts':
            `${DECLARATION}\nexport const schemaExtensions = [acmeOrganizationColumns];\n`,
        }),
      ),
    ).not.toThrow();
  });

  describe('an overlay module declares only through its backend entry (issue #1946)', () => {
    // The platform reads `schemaExtensions` off the module's `backend` export
    // (`overlay/overlay-schema.ts`). A declaration the entry never reaches passes
    // a walk that accepts any file under the module and then declares nothing.
    const MODULE = 'apps/example/modules/example_overlay';
    const ENTRY = `${MODULE}/backend.ts`;
    const COLLECTING_ENTRY = [
      "import { acmeOrganizationColumns } from './columns.js';",
      'export const schemaExtensions = [acmeOrganizationColumns];',
    ].join('\n');

    it('passes a declaration in a file the entry imports and exports as schemaExtensions', () => {
      // The reference shape: `overlay_notes_fixture/columns.ts` + `backend.ts`.
      expect(() =>
        assertNoSchemaExtensionDeclarations(
          coreSources({ [ENTRY]: COLLECTING_ENTRY, [`${MODULE}/columns.ts`]: DECLARATION }),
        ),
      ).not.toThrow();
    });

    it('passes a declaration the entry reaches through another of the module files', () => {
      expect(() =>
        assertNoSchemaExtensionDeclarations(
          coreSources({
            [ENTRY]:
              "import { all } from './schema/index.js';\nexport const schemaExtensions = all;\n",
            [`${MODULE}/schema/index.ts`]:
              "import { acmeOrganizationColumns } from '../columns.js';\nexport const all = [acmeOrganizationColumns];\n",
            [`${MODULE}/columns.ts`]: DECLARATION,
          }),
        ),
      ).not.toThrow();
    });

    it('passes a schemaExtensions export the entry re-exports from another file', () => {
      expect(() =>
        assertNoSchemaExtensionDeclarations(
          coreSources({
            [ENTRY]: "export { schemaExtensions } from './columns.js';\n",
            [`${MODULE}/columns.ts`]:
              `${DECLARATION}\nexport const schemaExtensions = [acmeOrganizationColumns];\n`,
          }),
        ),
      ).not.toThrow();
    });

    it('refuses a declaration in a module file the entry never imports, naming the entry', () => {
      let message = '';
      try {
        assertNoSchemaExtensionDeclarations(
          coreSources({
            [ENTRY]: 'export const entities = [];\nexport const schemaExtensions = [];\n',
            [`${MODULE}/columns.ts`]: DECLARATION,
          }),
        );
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/apps\/example\/modules\/example_overlay\/columns\.ts:2/);
      expect(message).toContain(`export it as 'schemaExtensions' from ${ENTRY}`);
      expect(message).toMatch(/does not reach/);
    });

    it('refuses a schemaExtensions export in a file the entry never imports', () => {
      expect(() =>
        assertNoSchemaExtensionDeclarations(
          coreSources({
            [ENTRY]: 'export const entities = [];\nexport const schemaExtensions = [];\n',
            [`${MODULE}/extensions.ts`]:
              "import { x } from './x.js';\nexport const schemaExtensions = [x];\n",
          }),
        ),
      ).toThrow(/extensions\.ts:2.*does not reach/s);
    });

    it('refuses a declaration the entry reaches only through a type-only import', () => {
      // `import type` is erased: the file is never evaluated, so nothing it calls runs.
      expect(() =>
        assertNoSchemaExtensionDeclarations(
          coreSources({
            [ENTRY]:
              "import type { acmeOrganizationColumns } from './columns.js';\nexport const schemaExtensions = [];\n",
            [`${MODULE}/columns.ts`]: DECLARATION,
          }),
        ),
      ).toThrow(/columns\.ts:2.*does not reach/s);
    });

    it('refuses a declaration when the entry exports no schemaExtensions', () => {
      expect(() =>
        assertNoSchemaExtensionDeclarations(
          coreSources({
            [ENTRY]: "import { acmeOrganizationColumns } from './columns.js';\nexport const x = acmeOrganizationColumns;\n",
            [`${MODULE}/columns.ts`]: DECLARATION,
          }),
        ),
      ).toThrow(/columns\.ts:2.*exports no 'schemaExtensions'/s);
    });

    it('refuses a declaration in a module with no backend entry at all', () => {
      expect(() =>
        assertNoSchemaExtensionDeclarations(coreSources({ [`${MODULE}/columns.ts`]: DECLARATION })),
      ).toThrow(/has no backend\.ts/);
    });
  });

  it('refuses one under a deployment but outside its overlay modules — nothing would read it', () => {
    // `specs/190-overlay-full-modules/` FR-065: the platform reads an overlay
    // module's `backend` export; a declaration beside `divergence.ts` would be
    // accepted here and then silently never declare anything.
    expect(() =>
      assertNoSchemaExtensionDeclarations(coreSources({ 'apps/example/columns.ts': DECLARATION })),
    ).toThrow(/application's own tree/);
  });

  it('still refuses one in the application tree outside `apps/`', () => {
    expect(() =>
      assertNoSchemaExtensionDeclarations(coreSources({ 'kernel/columns.ts': DECLARATION })),
    ).toThrow(/application's own tree/);
  });

  it('passes a tree that only mentions the API in a comment or a string', () => {
    expect(() =>
      assertNoSchemaExtensionDeclarations(
        mergeSources(
          coreSources({
            'kernel/doc.ts': "// defineColumnExtension({ host: 'organizations' })\nexport const s = 'schemaExtensions';\n",
          }),
          packageSources(workspaceModule, { 'src/backend/index.ts': 'export const entities = [];\n' }),
        ),
      ),
    ).not.toThrow();
  });
});
