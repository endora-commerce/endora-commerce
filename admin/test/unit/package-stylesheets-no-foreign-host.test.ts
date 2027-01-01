/**
 * The panel's stylesheets load nothing from a foreign host (#3069).
 *
 * `puck.css` of `@puckeditor/core` starts with an `@import` of a font on a third
 * party's server, and the server changed between 0.23 and 0.24. The instance's
 * content policy refuses a host it does not name, and Vite then reports the whole
 * stylesheet as failed: the page editor's route crashes. The editors import
 * `no-external.css` instead, the same rules without that line.
 *
 * Every stylesheet a package imports by specifier is built here with Vite, so
 * what is asserted is what a build ships. Dropping the import altogether is no
 * way out either: Puck then injects its own copy at run time, foreign `@import`
 * included, unless `--_puck-styles-loaded` says that the static one is there.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PACKAGES = resolve(__dirname, '../../../packages');
const STYLESHEET_IMPORT = /^import\s+['"]([^'".][^'"]*\.css)['"]/gm;
/** `@import "https://…"`, `@import url(//…)`: any host, whatever its name. */
const FOREIGN_IMPORT = /@import\s+(?:url\(\s*)?['"]?(?:https?:)?\/\/[^;]*/gi;

interface StylesheetImport {
  readonly importer: string;
  readonly specifier: string;
}

function sourcesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'dist' ? [] : sourcesUnder(path);
    return /\.tsx?$/.test(entry.name) && !/\.(?:test|d)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const imports: StylesheetImport[] = sourcesUnder(PACKAGES).flatMap((importer) =>
  [...readFileSync(importer, 'utf8').matchAll(STYLESHEET_IMPORT)].map((match) => ({ importer, specifier: match[1]! })),
);

let root = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'package-stylesheets-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The CSS Vite emits for one import, resolved from the package that writes it. */
async function builtCss({ importer, specifier }: StylesheetImport, index: number): Promise<string> {
  const entry = join(root, `entry-${String(index)}.js`);
  writeFileSync(entry, `import ${JSON.stringify(createRequire(importer).resolve(specifier))};\n`, 'utf8');
  const output = (await build({
    configFile: false,
    logLevel: 'silent',
    root,
    build: { write: false, rollupOptions: { input: entry } },
  })) as Rolldown.RolldownOutput;
  return output.output
    .map((file) => (file.type === 'asset' && file.fileName.endsWith('.css') ? String(file.source) : ''))
    .join('\n');
}

describe('the stylesheets the packages import (#3069)', () => {
  it('finds the three editors that load the page builder’s stylesheet', () => {
    const importers = imports
      .filter(({ specifier }) => specifier.startsWith('@puckeditor/core/'))
      .map(({ importer }) => relative(PACKAGES, importer).replaceAll('\\', '/'));
    expect(importers).toEqual(
      expect.arrayContaining([
        'modules/cms/src/admin/components/PageBuilderEditor.tsx',
        'modules/document_templates/src/admin/pages/DocumentTemplateEditor.tsx',
        'page-builder-admin/src/email/EmailEditorPane.tsx',
      ]),
    );
  });

  it.each(imports.map((entry, index) => ({ ...entry, index, name: relative(PACKAGES, entry.importer) })))(
    '$name: $specifier builds to a stylesheet with no import from a foreign host',
    async ({ importer, specifier, index }) => {
      const css = await builtCss({ importer, specifier }, index);
      expect(css).not.toBe('');
      expect(css.match(FOREIGN_IMPORT) ?? []).toEqual([]);
      if (specifier.startsWith('@puckeditor/core/')) expect(css).toContain('--_puck-styles-loaded');
    },
  );
});
