import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2389 (`specs/202-product-visibility-rules/` D18, TM-20) — who calls
 * `orderCommandPort.place` and `cartWritePort`.
 *
 * An administrator may be restricted to a product visibility category, and
 * neither port checks a line against it. `place` refuses an administrator who
 * is not impersonating a customer; `cartWritePort` cannot tell a checked call
 * from an unchecked one, so its caller owes the check. That rule is held here,
 * by the callers in this repository: each is listed with who it acts for and
 * who checks an administrator's lines.
 *
 * A new file that calls or resolves one of the ports, and one more call in a
 * listed file, fail until reviewed and listed; so does an entry that no longer
 * matches. Read from the syntax tree, so a comment is not a caller. A
 * deployment's overlay in a repository of its own is not reached.
 */
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');

type Actor = 'customer' | 'administrator' | 'api_key';
interface Caller {
  /** Calls per method. */
  readonly calls: Readonly<Record<string, number>>;
  readonly actors: readonly Actor[];
  /** The function this file calls to check an administrator's lines, or why none is needed. */
  readonly administratorLines?: { readonly checkedBy: string } | { readonly notChecked: string };
}

const CART_WRITERS: Readonly<Record<string, Caller>> = {
  'packages/modules/orders/src/backend/services/order-api-intake-service.ts': {
    calls: { addItems: 1 },
    actors: ['api_key'],
  },
  'packages/modules/orders/src/backend/services/order-creation-admin-service.ts': {
    calls: { addItems: 1 },
    actors: ['administrator'],
    administratorLines: { checkedBy: 'assertOrderLinesInCategory' },
  },
  'packages/modules/orders/src/backend/services/order-reorder-service.ts': {
    calls: { replaceItemsForCustomer: 1 },
    actors: ['customer', 'administrator'],
    administratorLines: { checkedBy: 'assertOrderLinesFor' },
  },
  'packages/modules/quick_order/src/backend/services/one-click-service.ts': {
    calls: { addItems: 1 },
    actors: ['customer'],
  },
  'packages/modules/quick_order/src/backend/services/quick-order-build-service.ts': {
    calls: { addItems: 1 },
    actors: ['customer', 'administrator'],
    administratorLines: { checkedBy: 'assertLinesInCategory' },
  },
  'packages/modules/quote_requests/src/backend/services/rfq-service.ts': {
    calls: { replaceItemsForCustomer: 1 },
    actors: ['customer', 'administrator'],
    administratorLines: { notChecked: 'the lines of an approved quote, checked when they were added (FR-041, FR-042)' },
  },
  'packages/modules/shopping_lists/src/backend/services/shopping-list-service.ts': {
    calls: { addItems: 1 },
    actors: ['customer'],
  },
};

/** Every `.place(` in the tree: the port's callers, and the calls that only share the name. */
const PLACE_CALLS: Readonly<Record<string, string>> = {
  'packages/modules/quick_order/src/backend/services/one-click-service.ts': 'the port, for the buyer (one-click buy)',
  'packages/modules/orders/src/backend/index.ts': 'the port, from the deprecated orderPlacementPort',
  'packages/modules/orders/src/backend/routes.external.ts': 'OrderApiIntakeService.place, not the port',
  'packages/modules/quick_order/src/backend/routes.one-click.ts': 'OneClickService.place, not the port',
};

/** Files outside the owner that name a port in code, so that resolve it or are handed it by name. */
const RESOLVERS: Readonly<Record<string, readonly string[]>> = {
  cartWritePort: [
    'packages/modules/orders/src/backend/index.ts',
    'packages/modules/orders/src/backend/plugin.ts',
    'packages/modules/orders/src/manifest.ts',
    'packages/modules/quick_order/src/backend/index.ts',
    'packages/modules/quote_requests/src/backend/index.ts',
    'packages/modules/quote_requests/src/manifest.ts',
    'packages/modules/shopping_lists/src/backend/index.ts',
  ],
  // `crm`, `payments` and `shipments` move an order's status; only `quick_order` places.
  orderCommandPort: [
    'packages/modules/crm/src/backend/index.ts',
    'packages/modules/payments/src/backend/index.ts',
    'packages/modules/quick_order/src/backend/index.ts',
    'packages/modules/shipments/src/backend/index.ts',
  ],
  orderPlacementPort: [],
};
const OWNER: Readonly<Record<string, string>> = {
  cartWritePort: 'packages/modules/carts/',
  orderCommandPort: 'packages/modules/orders/',
  orderPlacementPort: 'packages/modules/orders/',
};
const CART_METHODS = ['addItem', 'addItems', 'getOrCreateForCustomer', 'replaceItemsForCustomer'];

interface SourceFacts {
  readonly calls: ReadonlyMap<string, number>;
  readonly names: ReadonlySet<string>;
}

function factsOf(file: string, text: string): SourceFacts {
  const calls = new Map<string, number>();
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) names.add(node.text);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee)) calls.set(callee.text, (calls.get(callee.text) ?? 0) + 1);
      // `this.addItem(…)` is a class calling its own method, never a port it holds.
      if (ts.isPropertyAccessExpression(callee)) {
        const own = callee.expression.kind === ts.SyntaxKind.ThisKeyword;
        const key = own ? `this.${callee.name.text}` : callee.name.text;
        calls.set(key, (calls.get(key) ?? 0) + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false));
  return { calls, names };
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.ts$/.test(name) && !/\.(test|d)\.ts$/.test(name)) out.push(path);
  }
  return out;
}

const INTERESTING = new RegExp(
  `\\b(${[...CART_METHODS, 'place', ...Object.keys(OWNER), 'CartWritePort'].join('|')})\\b`,
);
const MODULES = join(REPO_ROOT, 'packages', 'modules');
const TREE: ReadonlyMap<string, SourceFacts> = new Map(
  [...readdirSync(MODULES).map((id) => join(MODULES, id, 'src')), join(REPO_ROOT, 'backend', 'src')]
    .filter((dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    .flatMap((dir) => sourceFiles(dir))
    .flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      if (!INTERESTING.test(text)) return [];
      return [[relative(REPO_ROOT, path).split(sep).join('/'), factsOf(path, text)] as const];
    }),
);

/**
 * The calls of the port's methods outside `carts`. `addItem` is a common name,
 * so it counts only in a file that names the port or its type.
 */
function cartWriteCalls(): Record<string, Record<string, number>> {
  const found: Record<string, Record<string, number>> = {};
  for (const [file, facts] of TREE) {
    if (file.startsWith(OWNER.cartWritePort!)) continue;
    const namesPort = facts.names.has('cartWritePort') || facts.names.has('CartWritePort');
    const calls = CART_METHODS.filter((method) => facts.calls.has(method) && (method !== 'addItem' || namesPort));
    if (calls.length > 0) found[file] = Object.fromEntries(calls.map((method) => [method, facts.calls.get(method)!]));
  }
  return found;
}

describe('who calls orderCommandPort.place and cartWritePort (issue #2389)', () => {
  it('the files that write a basket through cartWritePort are the listed ones, call for call', () => {
    expect(cartWriteCalls()).toEqual(
      Object.fromEntries(Object.entries(CART_WRITERS).map(([file, caller]) => [file, caller.calls])),
    );
  });

  it('a caller that acts for an administrator checks the lines, or says why it need not', () => {
    for (const [file, caller] of Object.entries(CART_WRITERS)) {
      if (!caller.actors.includes('administrator')) continue;
      expect(caller.administratorLines, file).toBeDefined();
      if (caller.administratorLines && 'checkedBy' in caller.administratorLines) {
        const check = caller.administratorLines.checkedBy;
        const calls = TREE.get(file)!.calls;
        expect(calls.has(check) || calls.has(`this.${check}`), `${file} no longer calls ${check}`).toBe(true);
      }
    }
  });

  it('nobody but the one-click buy places through the port', () => {
    const files = [...TREE].filter(([, facts]) => facts.calls.has('place')).map(([file]) => file);
    expect(files.sort()).toEqual(Object.keys(PLACE_CALLS).sort());
  });

  it.each(Object.keys(RESOLVERS))('%s is resolved by the listed files only', (port) => {
    const files = [...TREE]
      .filter(([file, facts]) => facts.names.has(port) && !file.startsWith(OWNER[port]!))
      .map(([file]) => file);
    expect(files.sort()).toEqual([...RESOLVERS[port]!].sort());
  });
});
