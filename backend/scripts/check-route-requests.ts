/**
 * CI check — **a route that reads a body or a query says which schema it reads it with** (issue
 * #3432), so that the API description can publish it (`packages/platform/src/http/request-shapes.ts`).
 *
 * A route says so in one of two places. `schema: { body, querystring }` is what Fastify validates
 * with, and nothing can drift there. `config: { request: { body, query } }` names the schema a handler
 * parses by itself; nothing is validated with it, so this check holds it to the handler: the same
 * expression has to be what the handler parses that part with.
 *
 *   - `undescribed` — a handler reads `request.body` or `request.query` and the route names no schema
 *     for it. The routes that stood when the check landed are in {@link ROUTE_REQUEST_LEDGER}, which
 *     only shrinks: an entry that is no longer true fails too.
 *   - `unread` — the handler is not in the file, so nobody can say what it reads. Ledgered the same way.
 *   - `another-schema` — `config.request` names a schema and the handler reads that part some other way:
 *     with another schema, or a field of it by hand, which the document would not list. Never ledgered:
 *     the document would be wrong rather than silent.
 *
 * What it cannot see: a request handed on whole to a function of another file, and a multipart form.
 * The document marks both `x-request-described: false` by itself, because the running route shows them.
 * Overlay modules are not in the population.
 *
 * Usage: `tsx scripts/check-route-requests.ts [--print-ledger]`; the option prints the ledger as
 * measured. Exit 0 = nothing new; 1 = a finding; 2 = it did not read what it judges.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import { ROUTE_REQUEST_LEDGER } from './ledgers/route-requests.js';
import { refuseVacuousModulePopulation } from './lib/module-population.js';
import { requireModuleLayout } from './lib/module-roots.js';
import { reportReadSize } from './lib/read-size.js';
import { UI_LAYER_DIRECTORIES } from './lib/ui-layer.js';
import { collectRouteSources } from '@endora-commerce/cli/rules/action-route-permissions.js';

export const PREFIX = '[route-requests]';

type Part = 'body' | 'query';
const PARTS: readonly Part[] = ['body', 'query'];
const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const ROUTE_OPTIONS = new Set(['preHandler', 'schema', 'config', 'handler', 'onRequest', 'preValidation']);
const PARSERS = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync']);

export type RouteRequestFindingKind = 'undescribed' | 'unread' | 'another-schema' | 'ledger-stale';

export interface RouteRequestFinding {
  readonly kind: RouteRequestFindingKind;
  readonly file: string;
  /** `POST /api/v1/orders: body`, the path as the source writes it. */
  readonly route: string;
  readonly detail: string;
}

/** `<file>` → the routes of it that name no schema for a part they read, or whose handler is elsewhere. */
export type RouteRequestLedger = Readonly<Record<string, readonly string[]>>;

export interface RouteRequestResult {
  readonly routes: number;
  /** Everything a ledger could hold, ledgered or not. */
  readonly undescribed: readonly RouteRequestFinding[];
  readonly findings: readonly RouteRequestFinding[];
}

export const REMEDIES: Readonly<Record<RouteRequestFindingKind, string>> = {
  undescribed:
    'Name the schema on the route: `config: { request: { body: X } }` with the constant the handler parses, or ' +
    '`schema` when Fastify is to validate with it. Moving a parse from the handler into `schema` changes when a ' +
    'request is refused. Do not add a ledger entry: the ledger holds the routes that stood when the check landed.',
  unread:
    'Write the handler in the file that registers the route, or name its schemas on the route in `schema`. ' +
    'What a handler of another file reads cannot be seen here.',
  'another-schema':
    'Name exactly the schema the handler parses this part with, and read every field out of that parse. The API ' +
    'description publishes the named schema as what the route accepts.',
  'ledger-stale':
    'The route is described now, or gone: delete its entry from `backend/scripts/ledgers/route-requests.ts`.',
};

interface Registration {
  readonly method: string;
  readonly path: string;
  readonly options: ts.Expression | undefined;
  readonly handler: ts.Expression | undefined;
}

const textOf = (node: ts.Node): string => node.getText().replace(/\s+/g, ' ');

const pathText = (node: ts.Node): string => textOf(node).replace(/^['"`]|['"`]$/g, '');

/** Through casts, parentheses and `!`. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)
    ? bare(node.expression)
    : node;
}

function registrationOf(call: ts.CallExpression): Registration | null {
  if (!ts.isPropertyAccessExpression(call.expression)) return null;
  const verb = call.expression.name.text;
  const [first, second, third] = call.arguments;
  if (first === undefined) return null;
  if (verb === 'route' && ts.isObjectLiteralExpression(first)) {
    const url = property(first, 'url');
    const method = property(first, 'method');
    if (!url || !method) return null;
    return { method: textOf(method).replace(/['"\s[\]]/g, ''), path: pathText(url), options: first, handler: property(first, 'handler') };
  }
  if (!VERBS.has(verb) || second === undefined) return null;
  const literalPath = /^['"`](\/|\$\{)/.test(first.getText());
  const [options, handler] = third === undefined ? [undefined, second] : [second, third];
  const routeOptions =
    options !== undefined && ts.isObjectLiteralExpression(options) &&
    options.properties.some((each) => each.name !== undefined && ROUTE_OPTIONS.has(each.name.getText()));
  if (!(isFunction(bare(handler)) || routeOptions || (literalPath && third !== undefined && !ts.isObjectLiteralExpression(third)))) return null;
  return { method: verb.toUpperCase(), path: pathText(first), options, handler };
}

type Fn = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;
const isFunction = (node: ts.Node | undefined): node is Fn =>
  node !== undefined &&
  (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node));

function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const each of object.properties) {
    if (ts.isPropertyAssignment(each) && each.name.getText() === name) return each.initializer;
    if (ts.isShorthandPropertyAssignment(each) && each.name.text === name) return each.name;
    if (ts.isMethodDeclaration(each) && each.name.getText() === name) return each as unknown as ts.Expression;
  }
  return undefined;
}

/** What one file binds by name: its functions and its constants. */
function bindingsOf(source: ts.SourceFile): ReadonlyMap<string, ts.Node> {
  const bindings = new Map<string, ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !bindings.has(node.name.text)) {
      bindings.set(node.name.text, bare(node.initializer));
    }
    if (ts.isFunctionDeclaration(node) && node.name && !bindings.has(node.name.text)) bindings.set(node.name.text, node);
    node.forEachChild(visit);
  };
  visit(source);
  return bindings;
}

/** The property of an options object, through a constant of the file and through a spread. */
function option(node: ts.Node | undefined, name: string, bindings: ReadonlyMap<string, ts.Node>, depth = 0): ts.Expression | undefined {
  if (node === undefined || depth > 4) return undefined;
  if (ts.isIdentifier(node)) return option(bindings.get(node.text), name, bindings, depth + 1);
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const own = property(node, name);
  if (own !== undefined) return own;
  for (const each of node.properties) {
    if (!ts.isSpreadAssignment(each)) continue;
    const spread = option(bare(each.expression), name, bindings, depth + 1);
    if (spread !== undefined) return spread;
  }
  return undefined;
}

/** The handler function itself: written in place, bound in the file, or wrapped in a call. */
function handlerOf(node: ts.Node | undefined, bindings: ReadonlyMap<string, ts.Node>, depth = 0): Fn | null {
  if (node === undefined || depth > 4) return null;
  if (isFunction(node)) return node;
  if (ts.isIdentifier(node)) return handlerOf(bindings.get(node.text), bindings, depth + 1);
  if (ts.isCallExpression(node)) {
    for (const argument of node.arguments) {
      const found = handlerOf(bare(argument), bindings, depth + 1);
      if (found) return found;
    }
  }
  return ts.isAsExpression(node) || ts.isParenthesizedExpression(node) ? handlerOf(node.expression, bindings, depth + 1) : null;
}

/**
 * For each part a function reads of its request, one entry per read: the expressions that read may be
 * parsed with, as written, and none for a read by hand (`request.query.page`).
 */
type Reads = Map<Part, (readonly string[])[]>;

function readsOf(fn: Fn, position: number, bindings: ReadonlyMap<string, ts.Node>, seen: ReadonlySet<string> = new Set()): Reads {
  const reads: Reads = new Map();
  const note = (part: Part, ...each: (readonly string[])[]): void => {
    reads.set(part, [...(reads.get(part) ?? []), ...each]);
  };
  const parameter = fn.parameters[position];
  const body = fn.body;
  if (parameter === undefined || body === undefined) return reads;

  /** A part under a name of its own: `const raw = request.query ?? {}`, `const { body } = request`. */
  const named = (part: Part, name: ts.BindingName): void => {
    if (!ts.isIdentifier(name)) return note(part, []);
    const uses: (readonly string[])[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && node.text === name.text && node !== name && isValue(node) && !isAskedForAKey(node)) uses.push(schemasOf(node));
      node.forEachChild(visit);
    };
    visit(body);
    note(part, ...(uses.length === 0 ? [[]] : uses));
  };
  const destructured = (pattern: ts.BindingName): void => {
    if (!ts.isObjectBindingPattern(pattern)) return;
    for (const element of pattern.elements) {
      const part = PARTS.find((each) => each === (element.propertyName ?? element.name).getText());
      if (part) named(part, element.name);
    }
  };
  if (!ts.isIdentifier(parameter.name)) {
    destructured(parameter.name);
    return reads;
  }
  const request = parameter.name.text;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && textOf(bare(node.expression)) === request) {
      const part = PARTS.find((each) => each === node.name.text);
      if (part) {
        const whole = outermost(node);
        if (ts.isVariableDeclaration(whole.parent)) named(part, whole.parent.name);
        else note(part, schemasOf(node));
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer && textOf(bare(node.initializer)) === request) destructured(node.name);
    // The request handed on whole to a function of this file: what that one reads, this one reads.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const at = node.arguments.findIndex((argument) => textOf(bare(argument)) === request);
      const callee = bindings.get(node.expression.text);
      const key = `${node.expression.text}#${String(at)}`;
      if (at >= 0 && isFunction(callee) && !seen.has(key)) {
        for (const [part, each] of readsOf(callee, at, bindings, new Set([...seen, key]))) note(part, ...each);
      }
    }
    node.forEachChild(visit);
  };
  visit(body);
  return reads;
}

/** Not the name of a property: `x.body`, `{ body: … }`. */
function isValue(node: ts.Identifier): boolean {
  const { parent } = node;
  return !(
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    ts.isBindingElement(parent) ||
    ts.isTypeNode(parent)
  );
}

/** `'currencyCode' in raw` asks for a key and reads no value: a refusal of a field, never a field. */
const isAskedForAKey = (node: ts.Identifier): boolean =>
  ts.isBinaryExpression(node.parent) && node.parent.right === node && node.parent.operatorToken.kind === ts.SyntaxKind.InKeyword;

/** The same value with its casts, its parentheses and its `?? {}`. */
function outermost(node: ts.Expression): ts.Expression {
  const { parent } = node;
  const same =
    ts.isAsExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isSatisfiesExpression(parent) ||
    (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);
  return same ? outermost(parent) : node;
}

/** What a whole part is parsed with where it stands, and nothing for a field of it. */
function schemasOf(node: ts.Expression): readonly string[] {
  const whole = outermost(node);
  return ts.isCallExpression(whole.parent) && whole.parent.expression !== whole ? parsedWith(whole.parent) : [];
}

/** `X` of `X.parse(…)`, and the arguments beside the request of a helper `parseOrThrow(X, …)`. */
function parsedWith(call: ts.CallExpression): string[] {
  if (ts.isPropertyAccessExpression(call.expression) && PARSERS.has(call.expression.name.text)) {
    return [textOf(bare(call.expression.expression))];
  }
  return call.arguments.map((argument) => textOf(bare(argument)));
}

export function checkRouteRequests(input: {
  readonly sources: ReadonlyMap<string, string>;
  readonly ledger: RouteRequestLedger;
}): RouteRequestResult {
  const undescribed: RouteRequestFinding[] = [];
  const findings: RouteRequestFinding[] = [];
  let routes = 0;

  for (const [file, text] of input.sources) {
    if (!/\.(get|post|put|patch|delete|route)\b/.test(text)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const bindings = bindingsOf(source);
    const visit = (node: ts.Node): void => {
      const registration = ts.isCallExpression(node) ? registrationOf(node) : null;
      if (registration) {
        routes += 1;
        judge(registration);
      }
      node.forEachChild(visit);
    };
    const judge = ({ method, path, options, handler }: Registration): void => {
      const route = `${method} ${path}`;
      const schema = option(options, 'schema', bindings);
      const named = option(option(options, 'config', bindings), 'request', bindings);
      const validated = { body: option(schema, 'body', bindings), query: option(schema, 'querystring', bindings) };
      const fn = handlerOf(handler && bare(handler), bindings);
      if (fn === null) {
        if (!validated.body && !validated.query) {
          undescribed.push({ kind: 'unread', file, route, detail: `the handler is \`${handler ? textOf(handler).slice(0, 80) : '?'}\`` });
        }
        return;
      }
      const reads = readsOf(fn, 0, bindings);
      for (const part of PARTS) {
        const name = option(named, part, bindings);
        const parsed = reads.get(part);
        const other = parsed?.find((each) => name !== undefined && !each.includes(textOf(bare(name))));
        if (name !== undefined && (parsed === undefined || other !== undefined)) {
          const actual =
            other === undefined ? `does not read \`${part}\`` : other.length === 0 ? 'reads it by hand as well' : `reads it with ${other.map((each) => `\`${each}\``).join(', ')}`;
          findings.push({ kind: 'another-schema', file, route: `${route}: ${part}`, detail: `it names \`${textOf(name)}\`, and the handler ${actual}` });
        } else if (name === undefined && validated[part] === undefined && parsed !== undefined) {
          undescribed.push({ kind: 'undescribed', file, route: `${route}: ${part}`, detail: `the handler reads \`${part}\` and the route names no schema for it` });
        }
      }
    };
    visit(source);
  }

  const open = new Map<string, Set<string>>();
  for (const finding of undescribed) {
    const key = finding.kind === 'unread' ? `${finding.route}: ?` : finding.route;
    (open.get(finding.file) ?? open.set(finding.file, new Set()).get(finding.file)!).add(key);
    if (!input.ledger[finding.file]?.includes(key)) findings.push(finding);
  }
  for (const [file, entries] of Object.entries(input.ledger)) {
    for (const route of entries) {
      if (!open.get(file)?.has(route)) findings.push({ kind: 'ledger-stale', file, route, detail: 'the ledger names it' });
    }
  }
  return { routes, undescribed, findings };
}

/** The ledger as this tree measures it. */
export function ledgerOf(undescribed: readonly RouteRequestFinding[]): RouteRequestLedger {
  const ledger: Record<string, string[]> = {};
  for (const { kind, file, route } of undescribed) {
    const key = kind === 'unread' ? `${route}: ?` : route;
    const entries = (ledger[file] ??= []);
    if (!entries.includes(key)) entries.push(key);
  }
  return Object.fromEntries(Object.entries(ledger).sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, routes]) => [file, routes.sort()]));
}

async function main(): Promise<void> {
  const layout = await requireModuleLayout(PREFIX);
  // A module's screens call `apiClient.post(path, body)`, which reads like a registration.
  const uiLayers = layout.moduleRoots
    .filter((root) => root.origin === 'workspace-package')
    .flatMap((root) => UI_LAYER_DIRECTORIES.map((layer) => `${join(root.directory, 'src', layer)}/`));
  const files = layout.sourceRoots
    .flatMap((root) => collectRouteSources(root))
    .filter((file) => !file.startsWith(`${layout.overlayRoot}/`))
    .filter((file) => !uiLayers.some((layer) => file.startsWith(layer)));
  const coverage = await refuseVacuousModulePopulation({
    prefix: PREFIX,
    manifestIndexPath: layout.manifestIndexPath,
    files,
    moduleIdOf: layout.moduleIdOfPath,
  });
  const sources = new Map(files.map((file) => [layout.keyOf(file), readFileSync(file, 'utf8')] as const));
  const result = checkRouteRequests({ sources, ledger: ROUTE_REQUEST_LEDGER });
  if (process.argv.includes('--print-ledger')) {
    console.log(JSON.stringify(ledgerOf(result.undescribed), null, 2));
    return;
  }
  reportReadSize({ prefix: PREFIX, files: files.length, sites: result.routes, coverage: [coverage] });
  if (result.routes === 0) {
    console.error(`${PREFIX} no file registers a route; refusing to report a vacuous pass`);
    process.exit(2);
  }
  const ledgered = Object.values(ROUTE_REQUEST_LEDGER).reduce((sum, routes) => sum + routes.length, 0);
  console.log(`${PREFIX} routes=${String(result.routes)} ledger-size=${String(ledgered)} findings=${String(result.findings.length)}`);
  if (result.findings.length === 0) return;
  for (const kind of Object.keys(REMEDIES) as RouteRequestFindingKind[]) {
    const mine = result.findings.filter((finding) => finding.kind === kind);
    if (mine.length === 0) continue;
    console.error(`\n[${kind}]\n${REMEDIES[kind]}\n`);
    for (const { file, route, detail } of mine) console.error(`  - ${file}: ${route} — ${detail}`);
  }
  process.exit(1);
}

// CLI only: the companion test imports this module and must not scan.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
