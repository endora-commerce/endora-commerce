/**
 * `check:module-layers` — a module package's admin layer and its backend layer
 * do not import each other, and the neutral layer they may both read stays
 * neutral (issue #2745; `specs/conventions/module-composition.md` § *Backend,
 * admin and the neutral layers*).
 *
 * ## Why this is a check and not a review checklist
 *
 * A module package compiles in two runtimes: `src/backend/` runs in Node and
 * `src/admin/` is a browser bundle (feature 091, R12). Each `tsconfig` program
 * compiles every file an import reaches, so one relative import across the line
 * puts the other runtime into the program — and nothing else refuses it:
 * `check:module-boundary` judges reaches *between* modules, and
 * `check:block-renderers` judges the renderer layers only. A test file is part
 * of a program too, so tests are judged like any other file.
 *
 * ## What each finding refuses
 *
 *  - `admin-imports-backend` — a file of the admin side (`src/admin/`,
 *    `src/admin-ui/`) naming a file of the module's own `src/backend/`.
 *  - `backend-imports-admin` — the reverse.
 *  - `neutral-layer-import` — a file of a neutral layer (`src/document/`,
 *    `src/neutral/`) naming anything outside its allowed set: its own neutral
 *    layers, the package's own JSON bundles, and `@endora-commerce/contracts`.
 *    A test file of the layer may name `vitest` as well, and nothing else.
 *  - `computed-specifier` — an `import()`, `require()` or `vi.mock()` whose
 *    specifier is not a string literal, in a file of a neutral layer. A finding
 *    and not a skip there: the layer's rule is an allowed set, and a specifier
 *    the rule cannot read is one it would report as inside it (issue #113).
 *
 * Every specifier shape is read: `import`, `import type`, `export … from`,
 * `import x = require()`, `import('…')` as a value and as a type, `require()`,
 * and the path argument of `vi.mock` and its siblings. A specifier is judged
 * relative (resolved against the file) or as the package's **own name**
 * (`<name>/backend`, `<name>/admin/…`), mapped to a layer through the
 * package's own `exports` map and build layout — never a spelled directory.
 *
 * ## What it cannot see, stated rather than discovered
 *
 *  - A computed specifier in an admin or backend file. It is counted and
 *    printed (`computed=`) rather than refused: the tree's one such site is an
 *    admin test naming `node:fs` at run time so the UI type-check, which has no
 *    Node types, does not see it — a crossing of neither layer.
 *  - A transitive crossing. An admin test importing `src/manifest.ts`, whose
 *    install, demo or CLI bodies lazily `import()` the backend, puts that backend
 *    into the admin test program in two hops; this rule judges one.
 *  - A file read at run time (`new URL('…', import.meta.url)` handed to `fs`):
 *    that is no program edge, and the bundles are read that way on purpose.
 *  - A module whose directory is not a package (the platform-resident
 *    lifecycle module, an overlay module): it has no layers to cross.
 *
 * ## One analysis, two hosts
 *
 * {@link describeModuleLayersPackage} reads one package off disk and
 * {@link checkModuleLayers} is pure over what it read. The repository host
 * (`backend/scripts/check-module-layers.ts`) supplies every module package;
 * `endora check` supplies the one a package declares.
 */
import { builtinModules } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import ts from 'typescript';

import { declaredExports, readEmitLayout } from '../lib/module-packages.js';
import { nodeWorkspaceFs } from '../lib/workspace-packages.js';

export const PREFIX = '[module-layers]';

/**
 * The layers compiled by the admin's browser program, by their source
 * directory. `admin-ui` is a sibling of `admin` (D-191) and is React the admin
 * renders, so it is on this side.
 */
export const ADMIN_SIDE_LAYERS: readonly string[] = ['admin', 'admin-ui'];

/** The layer that runs in Node and composes the module. */
export const BACKEND_SIDE_LAYERS: readonly string[] = ['backend'];

/**
 * The neutral layers this rule judges: code both sides may import, so it must
 * compile in both programs. `document` is `quote_requests`' quote texts (issue
 * #2582); `neutral` is the one name the convention gives a module whose shared
 * code is not document text. The e-mail layer is neutral too, and its import set
 * is `check:block-renderers`' to judge, so it is not here.
 */
export const NEUTRAL_LAYERS: readonly string[] = ['document', 'neutral'];

/** The only packages a neutral layer may name. A subpath of one counts as it. */
export const NEUTRAL_ALLOWED_PACKAGES: readonly string[] = ['@endora-commerce/contracts'];

/** The one more package a neutral layer's own test file may name. */
export const NEUTRAL_TEST_ALLOWED_PACKAGES: readonly string[] = ['vitest'];

export type ModuleLayersFindingKind =
  | 'admin-imports-backend'
  | 'backend-imports-admin'
  | 'neutral-layer-import'
  | 'computed-specifier';

/** What an author does about each finding. Printed once per kind. */
export const REMEDIES: Readonly<Record<ModuleLayersFindingKind, string>> = {
  'admin-imports-backend':
    'The admin layer is a browser bundle and the backend runs in Node; an import across puts ' +
    'one runtime into the other program. If both layers need the code at run time, move it ' +
    "into the module's neutral layer (`src/neutral/`, or `src/document/` for document text) " +
    'and import it from there. If a test crosses only to compare two copies, pin each copy ' +
    'in a test of its own layer instead.',
  'backend-imports-admin':
    'The backend runs in Node and the admin layer is a browser bundle; an import across puts ' +
    'one runtime into the other program. If both layers need the code at run time, move it ' +
    "into the module's neutral layer (`src/neutral/`, or `src/document/` for document text) " +
    'and import it from there. If a test crosses only to compare two copies, pin each copy ' +
    'in a test of its own layer instead.',
  'neutral-layer-import':
    'A neutral layer compiles in the backend program and in the admin program, so it imports ' +
    'only pure code: its own neutral layers, the package’s own JSON bundles and ' +
    '`@endora-commerce/contracts` (a test of the layer may add `vitest`). Nothing that needs ' +
    'Node or a DOM, and nothing from the admin or the backend layer.',
  'computed-specifier':
    'Write the specifier as a string literal. A specifier this check cannot read is one it ' +
    'would report as clean.',
};

export interface ModuleLayersFinding {
  readonly kind: ModuleLayersFindingKind;
  readonly packageName: string;
  readonly moduleId: string;
  /** Absolute path of the file the finding is in. */
  readonly path: string;
  readonly line: number;
  /** The specifier as written, or `null` for a computed one. */
  readonly specifier: string | null;
  readonly detail: string;
}

/** One module package, as this rule reads it. */
export interface ModuleLayersPackage {
  readonly packageName: string;
  readonly moduleId: string;
  readonly packageRoot: string;
  /** The directory the package's layers are directories of, absolute. */
  readonly sourceRoot: string;
  /**
   * Each `exports` subpath mapped to the layer it publishes — the first
   * directory below {@link ModuleLayersPackage.sourceRoot} its target compiles
   * from, or `''` for a target at the root (the manifest).
   */
  readonly subpathLayers: ReadonlyMap<string, string>;
  /** Every source file under the source root, absolute and sorted. */
  readonly files: readonly string[];
}

/** One specifier a file names, or a computed one. */
export interface ImportSite {
  /** `null` when the specifier is not a string literal. */
  readonly specifier: string | null;
  readonly line: number;
}

export interface ModuleLayersResult {
  readonly findings: readonly ModuleLayersFinding[];
  /** Files opened, over every package. */
  readonly filesRead: number;
  /** Import sites judged — those in a file of a judged layer. */
  readonly sitesJudged: number;
  /** Computed specifiers in an admin or backend file: counted, not judged. */
  readonly computedUnjudged: number;
  /** `<packageName> <layer>` of every published judged layer the walk read a file of. */
  readonly layersRead: ReadonlySet<string>;
}

const SOURCE_FILE_RE = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs)$/;
const DECLARATION_RE = /\.d\.[mc]?ts$/;
const TEST_FILE_RE = /\.(?:test|spec)\.[mc]?[tj]sx?$/;
const VI_PATH_METHODS: ReadonlySet<string> = new Set([
  'mock',
  'doMock',
  'unmock',
  'doUnmock',
  'importActual',
  'importMock',
]);
const NODE_BUILTINS: ReadonlySet<string> = new Set(builtinModules);

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Every source file under `directory`, sorted; `node_modules` and declarations skipped. */
export function walkSources(directory: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(directory).sort();
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry === 'node_modules') continue;
    const path = join(directory, entry);
    if (isDirectory(path)) walkSources(path, out);
    else if (SOURCE_FILE_RE.test(entry) && !DECLARATION_RE.test(entry)) out.push(path);
  }
  return out;
}

/** Where a declared `exports` target's sources live (`check:block-renderers`' derivation). */
function sourceDirectoryOf(
  packageRoot: string,
  target: string,
  emit: { readonly rootDir: string; readonly outDir: string } | null,
): string {
  const within = dirname(target.replace(/^\.\//, ''));
  if (emit === null) return join(packageRoot, ...within.split('/'));
  const prefix = emit.outDir === '' ? '' : `${emit.outDir}/`;
  const below =
    prefix !== '' && `${within}/`.startsWith(prefix) ? `${within}/`.slice(prefix.length) : `${within}/`;
  const source = emit.rootDir === '' ? below : `${emit.rootDir}/${below}`;
  return join(packageRoot, ...source.split('/').filter((segment) => segment !== ''));
}

/** The first directory of `path` below `root`, `''` for a file at the root, `null` outside it. */
function firstSegmentBelow(root: string, path: string): string | null {
  const rel = relative(root, path);
  if (rel === '') return '';
  if (rel.startsWith('..') || rel.startsWith(sep) || /^[A-Za-z]:/.test(rel)) return null;
  const parts = rel.split(sep);
  return parts.length === 1 ? '' : parts[0]!;
}

/**
 * Read one module package off disk, from what the package says about itself.
 *
 * Returns `null` for a directory that is not a module package.
 */
export function describeModuleLayersPackage(packageRoot: string): ModuleLayersPackage | null {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
  const endora = manifest['endora'] as { type?: unknown; id?: unknown } | undefined;
  if (endora?.type !== 'module' || typeof endora.id !== 'string' || endora.id === '') return null;
  const packageName = typeof manifest['name'] === 'string' ? manifest['name'] : packageRoot;

  const emit = readEmitLayout(packageRoot, packageName, nodeWorkspaceFs());
  const exportsMap = declaredExports(manifest);
  // A package that declares a build layout ships sources, and its layers are
  // read there; a published one is read where its root target points.
  const rootTarget = exportsMap.get('.');
  const sourceRoot =
    emit !== null
      ? join(packageRoot, ...emit.rootDir.split('/').filter((segment) => segment !== ''))
      : rootTarget !== undefined
        ? sourceDirectoryOf(packageRoot, rootTarget, null)
        : packageRoot;

  const subpathLayers = new Map<string, string>();
  for (const [subpath, target] of exportsMap) {
    const layer = firstSegmentBelow(sourceRoot, join(sourceDirectoryOf(packageRoot, target, emit), 'x'));
    if (layer !== null) subpathLayers.set(subpath, layer);
  }

  return {
    packageName,
    moduleId: endora.id,
    packageRoot,
    sourceRoot,
    subpathLayers,
    files: walkSources(sourceRoot),
  };
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/** Every specifier a source file names, in every shape that makes a program edge. */
export function importSitesOf(text: string, path: string): ImportSite[] {
  const kind = /\.[mc]?[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const sites: ImportSite[] = [];
  const literal = (node: ts.Node | undefined): string | null =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined
    ) {
      sites.push({ specifier: literal(node.moduleSpecifier), line: lineOf(sf, node) });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      sites.push({ specifier: literal(node.moduleReference.expression), line: lineOf(sf, node) });
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      sites.push({
        specifier: ts.isLiteralTypeNode(argument) ? literal(argument.literal) : null,
        line: lineOf(sf, node),
      });
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      const isViPath =
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'vi' &&
        VI_PATH_METHODS.has(callee.name.text);
      if ((isDynamicImport || isRequire || isViPath) && node.arguments.length > 0) {
        const argument = node.arguments[0]!;
        // `vi.mock(import('./x.js'))` — the inner `import()` is its own site.
        const nested = isViPath && ts.isCallExpression(argument) && argument.expression.kind === ts.SyntaxKind.ImportKeyword;
        if (!nested) sites.push({ specifier: literal(argument), line: lineOf(sf, node) });
      }
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return sites;
}

/** What a specifier names, from where the package stands. */
type Target =
  /** A layer of this package: a directory below its source root, or `''` for a root file. */
  | { readonly kind: 'layer'; readonly layer: string }
  /** A file of this package outside its source root (a bundle). */
  | { readonly kind: 'package-file'; readonly path: string }
  /** A file outside this package, by relative path. */
  | { readonly kind: 'outside' }
  /** Another package, by name. */
  | { readonly kind: 'package'; readonly name: string };

function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

function targetOf(pkg: ModuleLayersPackage, fromFile: string, specifier: string): Target {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const absolute = resolve(dirname(fromFile), specifier);
    const layer = firstSegmentBelow(pkg.sourceRoot, absolute);
    if (layer !== null) return { kind: 'layer', layer };
    if (firstSegmentBelow(pkg.packageRoot, absolute) !== null) {
      return { kind: 'package-file', path: absolute };
    }
    return { kind: 'outside' };
  }
  if (specifier === pkg.packageName || specifier.startsWith(`${pkg.packageName}/`)) {
    const subpath = `.${specifier.slice(pkg.packageName.length)}`;
    const declared = pkg.subpathLayers.get(subpath);
    if (declared !== undefined) return { kind: 'layer', layer: declared };
    // A deep subpath the map does not publish is still a reach into the layer
    // its first segment names.
    return { kind: 'layer', layer: subpath === '.' ? '' : subpath.slice(2).split('/')[0]! };
  }
  return { kind: 'package', name: packageNameOf(specifier) };
}

function isNodeBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:') || NODE_BUILTINS.has(packageNameOf(specifier));
}

function describeTarget(pkg: ModuleLayersPackage, target: Target): string {
  switch (target.kind) {
    case 'layer':
      return target.layer === '' ? 'a file at the source root (the manifest)' : `the \`${target.layer}\` layer`;
    case 'package-file':
      return `\`${relative(pkg.packageRoot, target.path).split(sep).join('/')}\` of this package`;
    case 'outside':
      return 'a file outside this package';
    case 'package':
      return `the package \`${target.name}\``;
  }
}

/** The side a layer is on, or `null` for a layer this rule does not place. */
function sideOf(layer: string): 'admin' | 'backend' | 'neutral' | null {
  if (ADMIN_SIDE_LAYERS.includes(layer)) return 'admin';
  if (BACKEND_SIDE_LAYERS.includes(layer)) return 'backend';
  if (NEUTRAL_LAYERS.includes(layer)) return 'neutral';
  return null;
}

function neutralAllows(specifier: string, target: Target, isTest: boolean): boolean {
  switch (target.kind) {
    case 'layer':
      return NEUTRAL_LAYERS.includes(target.layer);
    case 'package-file':
      return target.path.endsWith('.json');
    case 'outside':
      return false;
    case 'package': {
      if (isNodeBuiltin(specifier)) return false;
      if (NEUTRAL_ALLOWED_PACKAGES.includes(target.name)) return true;
      return isTest && NEUTRAL_TEST_ALLOWED_PACKAGES.includes(target.name);
    }
  }
}

/**
 * Judge every package. `read` is the file reader — injected so a fixture can
 * enter as text, and so the analysis stays pure over what was read.
 */
export function checkModuleLayers(
  packages: readonly ModuleLayersPackage[],
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): ModuleLayersResult {
  const findings: ModuleLayersFinding[] = [];
  const layersRead = new Set<string>();
  let filesRead = 0;
  let sitesJudged = 0;
  let computedUnjudged = 0;

  for (const pkg of packages) {
    const published = new Set(pkg.subpathLayers.values());
    for (const file of pkg.files) {
      filesRead += 1;
      const layer = firstSegmentBelow(pkg.sourceRoot, file);
      const side = layer === null ? null : sideOf(layer);
      if (side === null || layer === null) continue;
      if (published.has(layer)) layersRead.add(`${pkg.packageName} ${layer}`);
      const isTest = TEST_FILE_RE.test(file);
      const where = `\`${relative(pkg.packageRoot, file).split(sep).join('/')}\``;

      for (const site of importSitesOf(read(file), file)) {
        sitesJudged += 1;
        const base = { packageName: pkg.packageName, moduleId: pkg.moduleId, path: file, line: site.line };
        if (site.specifier === null) {
          if (side !== 'neutral') {
            computedUnjudged += 1;
            continue;
          }
          findings.push({
            ...base,
            kind: 'computed-specifier',
            specifier: null,
            detail: `${where} (the neutral \`${layer}\` layer) names a module by a computed specifier`,
          });
          continue;
        }
        const target = targetOf(pkg, file, site.specifier);
        const targetSide = target.kind === 'layer' ? sideOf(target.layer) : null;
        if (side === 'admin' && targetSide === 'backend') {
          findings.push({
            ...base,
            kind: 'admin-imports-backend',
            specifier: site.specifier,
            detail: `${where} (the \`${layer}\` layer) imports '${site.specifier}', ${describeTarget(pkg, target)}`,
          });
        } else if (side === 'backend' && targetSide === 'admin') {
          findings.push({
            ...base,
            kind: 'backend-imports-admin',
            specifier: site.specifier,
            detail: `${where} (the \`${layer}\` layer) imports '${site.specifier}', ${describeTarget(pkg, target)}`,
          });
        } else if (side === 'neutral' && !neutralAllows(site.specifier, target, isTest)) {
          const what =
            target.kind === 'package' && isNodeBuiltin(site.specifier)
              ? 'a Node built-in'
              : describeTarget(pkg, target);
          findings.push({
            ...base,
            kind: 'neutral-layer-import',
            specifier: site.specifier,
            detail: `${where} (the neutral \`${layer}\` layer) imports '${site.specifier}', ${what}`,
          });
        }
      }
    }
  }
  return { findings, filesRead, sitesJudged, computedUnjudged, layersRead };
}

/**
 * The judged layers a package publishes, as `<packageName> <layer>` — the
 * `exports` map's answer to "which of these layers exist", held against the
 * layers the walk read a file of ({@link ModuleLayersResult.layersRead}).
 */
export function judgedLayersDeclared(pkg: ModuleLayersPackage): readonly string[] {
  return [...new Set(pkg.subpathLayers.values())]
    .filter((layer) => sideOf(layer) !== null)
    .map((layer) => `${pkg.packageName} ${layer}`);
}

/** A finding's file, relative to its package, for a message. */
export function displayPath(pkg: ModuleLayersPackage, path: string): string {
  return relative(pkg.packageRoot, path).split(sep).join('/');
}
