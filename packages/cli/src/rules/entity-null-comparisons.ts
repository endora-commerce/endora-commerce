/**
 * `check:entity-null-comparisons` — a nullable column of a loaded entity is not
 * compared with `null` alone (issue #3257).
 *
 * MikroORM runs with `forceUndefined: true`, so a column that is NULL in the
 * database is `undefined` on a loaded entity. `row.field === null` is then never
 * true and `row.field !== null` always is, and the compiler accepts both,
 * because the field is declared `T | null`. A test that writes and reads through
 * one entity manager does not catch it: the row still holds the `null` it was
 * given.
 *
 * **What it refuses.** `=== null` and `!== null`, either way round, on a
 * property declared by a class in an `*.entity.ts`, unless the same condition
 * also tests that property for `undefined`. `== null`, `!= null` and `?? null`
 * are the forms to write.
 *
 * **Why the type checker.** `row.groupId !== null` reads the same on an entity,
 * on a wire type and on a command's input, and only the first is a fault. The
 * declaration behind the property is the only thing that tells them apart, and
 * it survives `Pick<…>`, a type parameter and another package's `.d.ts`.
 *
 * **What it does not see.** An entity handed over as another type (an interface
 * of its own, a snapshot), and a field first copied into a variable. The
 * declaration is gone there, so a person has to read such code.
 *
 * There is no ledger: every site has a one-word repair.
 */
import { existsSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join } from 'node:path';
import ts from 'typescript';

export const PREFIX = '[entity-null-comparisons]';

/** A cheap pre-filter: only a file that compares strictly with `null` can hold a site. */
export const NULL_COMPARISON_HINT = /[!=]==\s*null\b|\bnull\s*[!=]==/;

/** Where an entity class is declared, as source or as a built package's types. */
const ENTITY_FILE = /\.entity\.(?:d\.)?ts$/;

export interface EntityNullComparison {
  readonly file: string;
  readonly line: number;
  /** The comparison as written, on one line. */
  readonly text: string;
  /** `Entity.property`, from the declaration. */
  readonly property: string;
}

export interface EntityNullComparisonInput {
  /** The files to judge: absolute path -> text. What they import is read from disk or from here. */
  readonly sources: ReadonlyMap<string, string>;
  readonly options: ts.CompilerOptions;
}

export interface EntityNullComparisonResult {
  /** Every strict comparison of a property with `null`, whoever declares the property. */
  readonly sites: number;
  readonly violations: readonly EntityNullComparison[];
  /**
   * Imports that resolve to nothing, listed only when a compared property has no
   * type: the verdict on that property would be a guess, so a host refuses.
   */
  readonly unresolvedImports: readonly string[];
}

/** Every backend source under `dir` this rule reads. An admin layer holds no entity, only wire types. */
export function collectEntityNullSources(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist') collectEntityNullSources(full, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** The compiler options a host found, set so that nothing is emitted and `null` is a type of its own. */
export function readCompilerOptions(configPath: string): ts.CompilerOptions {
  const read = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  const directory = join(configPath, '..');
  const parsed = ts.parseJsonConfigFileContent(read.config ?? {}, { ...ts.sys, readDirectory: () => [] }, directory);
  return parsed.options;
}

type PropertyRead = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
    ? unwrap(node.expression)
    : node;
}

const isNull = (node: ts.Expression): boolean => unwrap(node).kind === ts.SyntaxKind.NullKeyword;

function isUndefined(node: ts.Expression): boolean {
  const value = unwrap(node);
  return ts.isIdentifier(value) && value.text === 'undefined';
}

function propertyRead(node: ts.Expression): PropertyRead | null {
  const value = unwrap(node);
  if (ts.isPropertyAccessExpression(value)) return value;
  return ts.isElementAccessExpression(value) && ts.isStringLiteralLike(value.argumentExpression) ? value : null;
}

const STRICT = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);
const LOOSE = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const LOGICAL = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken]);

/** The property a node compares strictly with `null`, or `null` when it does no such thing. */
function comparedWithNull(node: ts.Node): PropertyRead | null {
  if (!ts.isBinaryExpression(node) || !STRICT.has(node.operatorToken.kind)) return null;
  if (isNull(node.right)) return propertyRead(node.left);
  return isNull(node.left) ? propertyRead(node.right) : null;
}

/** One spelling for one property: no blanks, no optional chain, no assertion. */
const spelling = (node: ts.Expression): string => unwrap(node).getText().replace(/\s+/g, '').replace(/\?\.|!\./g, '.');

/** The outermost `&&` / `||` / `!` the comparison is an operand of. */
function conditionOf(comparison: ts.Node): ts.Node {
  let top = comparison;
  for (;;) {
    const parent = top.parent;
    const joins =
      ts.isParenthesizedExpression(parent) ||
      ts.isPrefixUnaryExpression(parent) ||
      (ts.isBinaryExpression(parent) && LOGICAL.has(parent.operatorToken.kind));
    if (!joins) return top;
    top = parent;
  }
}

/** `true` when an operand of the condition tests the same property for `undefined`. */
function testsUndefined(condition: ts.Node, property: string): boolean {
  if (ts.isParenthesizedExpression(condition)) return testsUndefined(condition.expression, property);
  if (ts.isPrefixUnaryExpression(condition)) return testsUndefined(condition.operand, property);
  if (!ts.isBinaryExpression(condition)) return false;
  const { left, right, operatorToken } = condition;
  if (LOGICAL.has(operatorToken.kind)) return testsUndefined(left, property) || testsUndefined(right, property);
  const loose = LOOSE.has(operatorToken.kind);
  if (!loose && !STRICT.has(operatorToken.kind)) return false;
  return [
    [left, right],
    [right, left],
  ].some(([subject, value]) => {
    if (subject === undefined || value === undefined) return false;
    if (isUndefined(value) || (loose && isNull(value))) return spelling(subject) === property;
    return (
      ts.isTypeOfExpression(subject) &&
      ts.isStringLiteralLike(value) &&
      value.text === 'undefined' &&
      spelling(subject.expression) === property
    );
  });
}

/** `Entity.property` when a class in an entity file declares the property. */
function entityPropertyOf(symbol: ts.Symbol | undefined): string | null {
  for (const declaration of symbol?.declarations ?? []) {
    const owner = declaration.parent;
    if (ts.isClassDeclaration(owner) && ENTITY_FILE.test(declaration.getSourceFile().fileName)) {
      return `${owner.name?.text ?? '(anonymous)'}.${symbol?.name ?? ''}`;
    }
  }
  return null;
}

function unresolvedImportsOf(program: ts.Program, options: ts.CompilerOptions, host: ts.CompilerHost): string[] {
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), (name) => name, options);
  const missing = new Set<string>();
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile) continue;
    for (const { fileName: specifier } of ts.preProcessFile(source.text, true, true).importedFiles) {
      // Node's own types are left out of the program on purpose.
      if (isBuiltin(specifier)) continue;
      const found = ts.resolveModuleName(specifier, source.fileName, options, host, cache).resolvedModule;
      if (found === undefined) missing.add(specifier);
    }
  }
  return [...missing].sort();
}

/** The analysis: one program over the given files, asked only about their comparisons with `null`. */
export function checkEntityNullComparisons(input: EntityNullComparisonInput): EntityNullComparisonResult {
  const options: ts.CompilerOptions = {
    ...input.options,
    noEmit: true,
    skipLibCheck: true,
    strictNullChecks: true,
    // The ambient types of a test runner or of Node are nothing an entity's property needs.
    types: [],
  };
  const roots = [...input.sources].filter(([, text]) => NULL_COMPARISON_HINT.test(text)).map(([file]) => file);
  if (roots.length === 0) return { sites: 0, violations: [], unresolvedImports: [] };

  const base = ts.createCompilerHost(options, true);
  const directories = new Set([...input.sources.keys()].map((file) => dirname(file)));
  const host: ts.CompilerHost = {
    ...base,
    fileExists: (file) => input.sources.has(file) || base.fileExists(file),
    readFile: (file) => input.sources.get(file) ?? base.readFile(file),
    directoryExists: (directory) => directories.has(directory) || (base.directoryExists?.(directory) ?? true),
    realpath: (file) => (input.sources.has(file) ? file : (base.realpath?.(file) ?? file)),
    getSourceFile: (file, version, onError, fresh) => {
      const text = input.sources.get(file);
      return text === undefined
        ? base.getSourceFile(file, version, onError, fresh)
        : ts.createSourceFile(file, text, version, true);
    },
  };
  const program = ts.createProgram({ rootNames: roots, options, host });
  const checker = program.getTypeChecker();

  let sites = 0;
  let untyped = 0;
  const violations: EntityNullComparison[] = [];
  for (const file of roots) {
    const source = program.getSourceFile(file);
    if (source === undefined) continue;
    const visit = (node: ts.Node): void => {
      const read = comparedWithNull(node);
      if (read !== null) {
        sites += 1;
        const symbol = checker.getSymbolAtLocation(
          ts.isPropertyAccessExpression(read) ? read.name : read.argumentExpression,
        );
        if (symbol === undefined) untyped += 1;
        const property = entityPropertyOf(symbol);
        if (property !== null && !testsUndefined(conditionOf(node), spelling(read))) {
          violations.push({
            file,
            line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            text: node.getText().replace(/\s+/g, ' '),
            property,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { sites, violations, unresolvedImports: untyped === 0 ? [] : unresolvedImportsOf(program, options, host) };
}

/** The finding as both hosts print it. */
export function describeEntityNullComparison(found: EntityNullComparison): string {
  return (
    `\`${found.text}\` — ${found.property} is \`undefined\` on a loaded entity when the column is NULL, ` +
    'so a comparison with `null` alone never sees it. Write `== null` or `!= null`, or read it as `?? null`.'
  );
}

/** Ledger identity of a finding over a package: the site as written, not its line. */
export const keyOf = (found: EntityNullComparison): string => `${found.file}|${found.property}|${found.text}`;
