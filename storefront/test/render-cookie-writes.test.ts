import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * No render changes a cookie.
 *
 * Next.js allows `cookies().set/delete` in a server action or a route handler only. In a render it
 * throws, and the page fails: a visitor who signed in with a basket met the error page on every
 * address of the shop, because the root layout's toast deleted the cookie it had just read. `tsc`
 * and the build accept the call, and a test that mocks the cookie store does not see it.
 *
 * This reads the source: starting at every exported function of a page or a layout and at every
 * component, it follows the calls — through relative imports — to a cookie write. A function marked
 * `'use server'` ends the walk, because calling it from a form is how a write is allowed.
 */

const ROOT = resolve(import.meta.dirname, '..');
const SCANNED = ['app', 'components', 'lib'];
const EXTENSIONS = ['.ts', '.tsx'];
/** The files whose exports Next.js renders. */
const RENDERED = /(^|\/)(page|layout|template|default|not-found|error|global-error|loading)\.tsx$/;

/** A route handler may write: its `GET` is no component. */
const HANDLER = /(^|\/)route\.tsx?$/;

type FunctionNode = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

interface Fn {
  /** `file#name`. */
  id: string;
  entry: boolean;
  writes: boolean;
  calls: string[];
}

function isFunction(node: ts.Node): node is FunctionNode {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node);
}

function startsWithUseServer(statements: readonly ts.Statement[]): boolean {
  const first = statements[0];
  return first !== undefined && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use server';
}

function isAction(node: FunctionNode): boolean {
  return node.body !== undefined && ts.isBlock(node.body) && startsWithUseServer(node.body.statements);
}

/** `cookies()`, awaited or not, in parentheses or not. */
function isCookieStore(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) return isCookieStore(node.expression);
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'cookies';
}

/** The functions of one module; `resolveImport` answers the file a relative specifier names. */
function functionsOf(file: string, text: string, resolveImport: (specifier: string) => string | null): Fn[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (startsWithUseServer(source.statements)) return [];
  const imported = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const target = resolveImport(statement.moduleSpecifier.text);
    const clause = statement.importClause;
    if (target === null || clause === undefined) continue;
    if (clause.name) imported.set(clause.name.text, `${target}#default`);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        imported.set(element.name.text, `${target}#${(element.propertyName ?? element.name).text}`);
      }
    }
  }

  const found: Fn[] = [];
  const declare = (name: string, node: FunctionNode, exported: boolean): void => {
    if (isAction(node)) return;
    const stores = new Set<string>();
    const fn: Fn = { id: `${file}#${name}`, entry: (/^[A-Z]/.test(name) && !HANDLER.test(file)) || (exported && RENDERED.test(file)), writes: false, calls: [] };
    const visit = (child: ts.Node): void => {
      if (isFunction(child) && isAction(child)) return;
      if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name) && child.initializer && isCookieStore(child.initializer)) {
        stores.add(child.name.text);
      }
      if (ts.isCallExpression(child)) {
        const callee = child.expression;
        if (ts.isIdentifier(callee)) fn.calls.push(imported.get(callee.text) ?? `${file}#${callee.text}`);
        else if (ts.isPropertyAccessExpression(callee) && (callee.name.text === 'set' || callee.name.text === 'delete')) {
          const target = callee.expression;
          if (isCookieStore(target) || (ts.isIdentifier(target) && stores.has(target.text))) fn.writes = true;
        }
      }
      ts.forEachChild(child, visit);
    };
    if (node.body) visit(node.body);
    found.push(fn);
  };
  for (const statement of source.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    const exported = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(statement)) {
      const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
      if (statement.name) declare(statement.name.text, statement, exported);
      if (isDefault) declare('default', statement, exported);
    } else if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer && isFunction(initializer)) declare(name.text, initializer, exported);
      }
    }
  }
  return found;
}

/** Every chain from a rendered function to a cookie write. */
function renderWrites(functions: readonly Fn[]): string[] {
  const byId = new Map(functions.map((fn) => [fn.id, fn]));
  const chainFrom = (fn: Fn, seen: Set<string>): string[] | null => {
    if (seen.has(fn.id)) return null;
    seen.add(fn.id);
    if (fn.writes) return [fn.id];
    for (const call of fn.calls) {
      const callee = byId.get(call);
      const rest = callee ? chainFrom(callee, seen) : null;
      if (rest) return [fn.id, ...rest];
    }
    return null;
  };
  return functions
    .filter((fn) => fn.entry && !fn.id.endsWith('#default'))
    .map((fn) => chainFrom(fn, new Set())?.join(' → '))
    .filter((chain): chain is string => chain !== undefined);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return EXTENSIONS.some((extension) => name.endsWith(extension)) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

function resolveFrom(file: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(file), specifier.replace(/\.js$/, ''));
  const hit = [...EXTENSIONS.map((extension) => base + extension), ...EXTENSIONS.map((extension) => join(base, `index${extension}`))].find((path) => existsSync(path));
  return hit === undefined ? null : relative(ROOT, hit);
}

describe('no render changes a cookie', () => {
  it('holds for every page, layout and component of the storefront', () => {
    const functions = SCANNED.flatMap((dir) => sourceFiles(join(ROOT, dir))).flatMap((path) =>
      functionsOf(relative(ROOT, path), readFileSync(path, 'utf8'), (specifier) => resolveFrom(path, specifier)),
    );
    // The walk reads something: the writers the storefront's actions use are among what it found.
    expect(functions.filter((fn) => fn.writes).map((fn) => fn.id)).toContain('lib/session.ts#setSessionCookie');
    expect(functions.filter((fn) => fn.entry).length).toBeGreaterThan(100);
    expect(renderWrites(functions)).toEqual([]);
  });

  const session = `import { cookies } from 'next/headers';
    export async function readAndClear() { const jar = await cookies(); jar.delete('x'); return null; }`;
  const chains = (page: string, file = 'app/page.tsx'): string[] =>
    renderWrites([
      ...functionsOf('lib/session.ts', session, () => null),
      ...functionsOf(file, page, (specifier) => (specifier === '../lib/session' ? 'lib/session.ts' : null)),
    ]);

  it.each([
    ['a component that clears what it read', `import { readAndClear } from '../lib/session'; export async function Toast() { await readAndClear(); return null; }`, 'components/Toast.tsx'],
    ['a page, through a helper of its own', `import { readAndClear } from '../lib/session'; async function load() { return readAndClear(); } export default async function Page() { await load(); return null; }`, 'app/page.tsx'],
    ['the metadata of a page', `import { cookies } from 'next/headers'; export async function generateMetadata() { (await cookies()).set('a', 'b'); return {}; }`, 'app/page.tsx'],
  ])('finds %s', (_name, page, file) => {
    expect(chains(page, file)).toHaveLength(1);
  });

  it.each([
    ['a server action beside the page', `import { readAndClear } from '../lib/session'; async function save() { 'use server'; await readAndClear(); } export default function Page() { return <form action={save} />; }`],
    ['a server action inside the page', `import { readAndClear } from '../lib/session'; export default function Page() { async function save() { 'use server'; await readAndClear(); } return <form action={save} />; }`],
    ['a module of server actions', `'use server'; import { readAndClear } from '../lib/session'; export async function Save() { await readAndClear(); }`],
    ['a route handler', `import { readAndClear } from '../lib/session'; export async function GET() { await readAndClear(); }`, 'app/route.ts'],
    ['a page that only reads', `import { cookies } from 'next/headers'; export default async function Page() { const jar = await cookies(); return jar.get('a'); }`],
    ['another object with a delete', `export default function Page() { const seen = new Set(); seen.delete('a'); return null; }`],
  ])('accepts %s', (_name, page, file = 'app/page.tsx') => {
    expect(chains(page, file)).toEqual([]);
  });
});
