/**
 * `specs/193-admin-form-extensions/` WP-P1, T120 (D-300.49, R-27.8) — writer completeness for the
 * product field set, **derived** from `catalog`'s sources.
 *
 * The seal refuses a server-enforced kind only when **no** registered writer lists the key
 * (`accepts-unenforceable`); it cannot see a Command nobody registered. So this test walks
 * `catalog`'s `src/backend/**` (tests excluded) and collects every action handed to the Command
 * Bus, whatever its `objectType`:
 *
 * - the `action` of every object literal that is a Command (an `action` beside a `run`);
 * - the first argument of the named audited-write helpers ({@link AUDITED_WRITE_HELPERS});
 * - an `action` bound to a parameter, resolved through every call site in these sources and its
 *   default; both branches of a ternary; a named constant;
 * - an `action` an object spread carries into a literal with a `run` (`{ ...BASE, run }`), read from
 *   the literal's type — unresolved, never skipped, when the type is not string literals.
 *
 * `auditEmit` and `recordAuditFromContext` are excluded: they record audit rows without a bus run.
 * It also collects the methods of `catalog`'s published ports (`src/ports/`) whose first parameter
 * is an `EntityManager` — a write on the caller's transaction, in no Command.
 *
 * Each collected action or port method is in exactly one of three lists, each entry with its
 * reason: a registered writer (`ctx.fieldSets`), ledgered (an unregistered writer of the set, with
 * the work package that registers it, or `foreign`), or not a write of this field set. An action
 * in none fails; an entry the walk did not collect fails (two-way); an action the walk cannot
 * resolve fails with its file and line; and so does an empty walk.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PRODUCT_FIELD_SET, type FieldDeclaration, type ProductUpdateHookData, type UpdateProductRequest } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { PRODUCT_BULK_UPDATE_ITEM_ACTION, changedAttributeKeysOf } from '../commands/product-hook-data.js';
import { Product } from '../entities/product.entity.js';
import { CatalogAdminService } from '../services/catalog-admin.service.js';
import { productFieldSetRegistration } from './product-field-set.js';

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BACKEND = join(PACKAGE, 'src', 'backend');
const PORTS = join(PACKAGE, 'src', 'ports');

/** The owner's audited-write helpers: the action is their first argument. */
const AUDITED_WRITE_HELPERS = ['#auditedWrite'] as const;
/**
 * Functions that hand back the Command they are given, with something added: the spread of their
 * Command parameter carries an action already collected where that Command was built. Listed by
 * name with why, and held to exist, so a new wrapper is a decision rather than a skip.
 */
const COMMAND_WRAPPERS: Readonly<Record<string, string>> = {
  boundedCategoryCommand:
    'services/category-write-wait.ts — issue #2949: bounds the lock waits of a Category Command whose action is ' +
    'collected where that Command is built',
  // `withCallerOptions` is the platform's since issue #1961 (`@endora-commerce/platform/commands`): it is
  // not in these sources, and its call sites hand it a Command built where its action is collected.
  withProductStatusHookData:
    'commands/product-status-hook-data.ts — spec 202 T049: adds the status hook data (and a run that reads it ' +
    'before and after) to a catalog status writer whose action is collected where that Command is built',
};
/** Calls that record an audit row without a bus run. */
const AUDIT_ONLY_CALLS = new Set(['auditEmit', 'recordAuditFromContext']);

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourcesUnder(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

interface Walk {
  /** action → where it was found (file:line, first site). */
  readonly actions: ReadonlyMap<string, string>;
  /** `<Interface>.<method>` of a port method whose first parameter is an `EntityManager`. */
  readonly portMethods: readonly string[];
  /** Helpers named in {@link AUDITED_WRITE_HELPERS} that the sources declare. */
  readonly helpersFound: ReadonlySet<string>;
  /** Wrappers named in {@link COMMAND_WRAPPERS} that the sources declare and spread a Command in. */
  readonly wrappersFound: ReadonlySet<string>;
  /** Sites whose action could not be resolved to a string, as `file:line: text`. */
  readonly unresolved: readonly string[];
}

/** Walk `catalog`'s sources, or — for the walk's own probes — the files given. */
function walk(files: readonly string[] = [...sourcesUnder(BACKEND), ...sourcesUnder(PORTS)]): Walk {
  const configPath = join(PACKAGE, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, PACKAGE);
  const program = ts.createProgram([...files], { ...parsed.options, noEmit: true });
  const checker = program.getTypeChecker();
  const ours = new Set(files);
  const sourceFiles = program.getSourceFiles().filter((file) => ours.has(file.fileName));

  const at = (node: ts.Node): string => {
    const file = node.getSourceFile();
    return `${relative(PACKAGE, file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  };
  const actions = new Map<string, string>();
  const unresolved: string[] = [];
  const helpersFound = new Set<string>();
  const wrappersFound = new Set<string>();

  /**
   * The wrapper a literal spreads its Command parameter in, by name, or `undefined`. Only a literal
   * whose every spread is a parameter of a function {@link COMMAND_WRAPPERS} names qualifies.
   */
  const wrapperOf = (literal: ts.ObjectLiteralExpression): string | undefined => {
    const spreads = literal.properties.filter(ts.isSpreadAssignment).map((spread) => spread.expression);
    const direct = spreads.filter((expr) => ts.isIdentifier(expr));
    if (direct.length === 0) return undefined;
    for (let current: ts.Node | undefined = literal.parent; current !== undefined; current = current.parent) {
      if (ts.isFunctionDeclaration(current) && current.name && current.name.text in COMMAND_WRAPPERS) {
        const parameters = new Set(current.parameters.map((parameter) => parameter.name.getText()));
        return direct.every((expr) => parameters.has(expr.getText())) ? current.name.text : undefined;
      }
    }
    return undefined;
  };

  /** Every call expression in the sources, for call-site resolution. */
  const calls: ts.CallExpression[] = [];
  const visitCalls = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visitCalls);
  };
  for (const file of sourceFiles) visitCalls(file);

  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const calleeName = (call: ts.CallExpression): ts.Node =>
    ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;

  /** The symbol a call site names a function by: the function's own name, or the variable it is bound to. */
  function functionSymbol(fn: ts.SignatureDeclaration): ts.Symbol | undefined {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return symbolOf(fn.name);
    if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent)) return symbolOf(fn.parent.name);
    if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isPropertyDeclaration(fn.parent)) return symbolOf(fn.parent.name);
    return undefined;
  }

  /** The arguments passed at index `index` to `fn` at its call sites in these sources. */
  function argumentsAt(fn: ts.SignatureDeclaration, index: number): Array<ts.Expression | undefined> {
    const target = functionSymbol(fn);
    if (target === undefined) return [];
    return calls.filter((call) => symbolOf(calleeName(call)) === target).map((call) => call.arguments[index]);
  }

  /** The string values `expr` can take, or `null` when it cannot be resolved. */
  function resolve(expr: ts.Expression, depth = 0): string[] | null {
    if (depth > 8) return null;
    if (ts.isStringLiteralLike(expr)) return [expr.text];
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
      return resolve(expr.expression, depth + 1);
    }
    if (ts.isConditionalExpression(expr)) {
      const a = resolve(expr.whenTrue, depth + 1);
      const b = resolve(expr.whenFalse, depth + 1);
      return a === null || b === null ? null : [...a, ...b];
    }
    if (ts.isIdentifier(expr)) {
      const symbol = symbolOf(expr);
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
      if (declaration && ts.isParameter(declaration)) return resolveParameter(declaration, depth);
      if (declaration && ts.isShorthandPropertyAssignment(declaration)) {
        const value = checker.getShorthandAssignmentValueSymbol(declaration);
        const parameter = value?.valueDeclaration;
        if (parameter && ts.isParameter(parameter)) return resolveParameter(parameter, depth);
      }
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
        return resolve(declaration.initializer, depth + 1);
      }
    }
    if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
      // `opts.action`, where `opts` is a parameter: the property of each call site's object literal.
      const owner = symbolOf(expr.expression)?.valueDeclaration;
      if (owner && ts.isParameter(owner)) {
        const fn = owner.parent;
        const sites = argumentsAt(fn, fn.parameters.indexOf(owner));
        if (sites.length === 0) return null;
        const values: string[] = [];
        for (const site of sites) {
          if (site === undefined || !ts.isObjectLiteralExpression(site)) return null;
          const property = site.properties.find(
            (p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText() === expr.name.text,
          );
          if (property === undefined) return null;
          const resolved = ts.isPropertyAssignment(property)
            ? resolve(property.initializer, depth + 1)
            : resolve((property as ts.ShorthandPropertyAssignment).name, depth + 1);
          if (resolved === null) return null;
          values.push(...resolved);
        }
        return values;
      }
    }
    // A literal or a union of literals the checker already knows.
    const type = checker.getTypeAtLocation(expr);
    const members = type.isUnion() ? type.types : [type];
    if (members.every((member) => member.isStringLiteral())) return members.map((member) => (member as ts.StringLiteralType).value);
    return null;
  }

  function resolveParameter(parameter: ts.ParameterDeclaration, depth: number): string[] | null {
    const fn = parameter.parent;
    const index = fn.parameters.indexOf(parameter);
    const values: string[] = [];
    if (parameter.initializer) {
      const fallback = resolve(parameter.initializer, depth + 1);
      if (fallback === null) return null;
      values.push(...fallback);
    }
    const sites = argumentsAt(fn, index);
    if (sites.length === 0 && values.length === 0) return null;
    for (const site of sites) {
      if (site === undefined) continue; // the default applies
      const resolved = resolve(site, depth + 1);
      if (resolved === null) return null;
      values.push(...resolved);
    }
    return values;
  }

  const record = (expr: ts.Expression): void => {
    const values = resolve(expr);
    if (values === null) {
      unresolved.push(`${at(expr)}: ${expr.getText()}`);
      return;
    }
    for (const value of values) if (!actions.has(value)) actions.set(value, at(expr));
  };

  const isAuditOnlyArgument = (node: ts.Node): boolean => {
    for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
      if (ts.isCallExpression(current)) {
        const name = calleeName(current);
        return ts.isIdentifier(name) || ts.isPrivateIdentifier(name) ? AUDIT_ONLY_CALLS.has(name.text) : false;
      }
      if (ts.isFunctionLike(current)) return false;
    }
    return false;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node) && !isAuditOnlyArgument(node)) {
      const named = (name: string) =>
        node.properties.find((p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === name);
      const action = named('action');
      if (action !== undefined && named('run') !== undefined) {
        if (ts.isPropertyAssignment(action)) record(action.initializer);
        else if (ts.isShorthandPropertyAssignment(action)) record(action.name);
        else unresolved.push(`${at(action)}: ${action.getText()}`);
      } else if (action === undefined && named('run') !== undefined) {
        // `{ ...BASE, objectId, run }`: the action arrives through a spread, so it is the literal's
        // type that names it. No `action` in the type at all is an object that is not a Command.
        const property = checker.getTypeAtLocation(node).getProperty('action');
        const wrapper = property === undefined ? undefined : wrapperOf(node);
        if (wrapper !== undefined) {
          wrappersFound.add(wrapper);
        } else if (property !== undefined) {
          const type = checker.getTypeOfSymbolAtLocation(property, node);
          const members = type.isUnion() ? type.types : [type];
          if (members.every((member) => member.isStringLiteral())) {
            for (const member of members) {
              const value = (member as ts.StringLiteralType).value;
              if (!actions.has(value)) actions.set(value, at(node));
            }
          } else {
            unresolved.push(`${at(node)}: ${node.getText().slice(0, 120)}`);
          }
        }
      }
    }
    if ((ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) && ts.isPrivateIdentifier(node.name)) {
      if ((AUDITED_WRITE_HELPERS as readonly string[]).includes(node.name.text)) helpersFound.add(node.name.text);
    }
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (ts.isPrivateIdentifier(name) && (AUDITED_WRITE_HELPERS as readonly string[]).includes(name.text)) {
        const first = node.arguments[0];
        if (first === undefined) unresolved.push(`${at(node)}: ${node.getText()}`);
        else record(first);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sourceFiles) visit(file);

  const portMethods: string[] = [];
  for (const file of sourceFiles.filter((f) => f.fileName.startsWith(PORTS))) {
    const visitPorts = (node: ts.Node): void => {
      if (ts.isInterfaceDeclaration(node)) {
        for (const member of node.members) {
          const parameters = ts.isMethodSignature(member)
            ? member.parameters
            : ts.isPropertySignature(member) && member.type && ts.isFunctionTypeNode(member.type)
              ? member.type.parameters
              : undefined;
          const first = parameters?.[0];
          if (first?.type && /\bEntityManager\b/.test(first.type.getText()) && member.name) {
            portMethods.push(`${node.name.text}.${member.name.getText()}`);
          }
        }
      }
      ts.forEachChild(node, visitPorts);
    };
    visitPorts(file);
  }

  return { actions, portMethods: portMethods.sort(), helpersFound, wrappersFound, unresolved };
}

type ProductFieldKey = (typeof PRODUCT_FIELD_SET.fields)[number]['key'];

/**
 * 2. Unregistered writers of the field set, with the keys each writes and the work package that
 * registers it, or `foreign`. While a key is written here, it accepts presentation kinds only (I-5).
 */
const LEDGERED: Readonly<Record<string, { readonly writes: readonly ProductFieldKey[]; readonly reason: string }>> = {
  'catalog.product.merge_reassign': {
    writes: ['audience'],
    reason: 'composite only — rewrites audience allow-lists for an Organization merge; audience admits no tightening (field-rules.md §2, D-300.35)',
  },
  'product.media.update': { writes: ['gallery'], reason: 'composite only — writes the gallery asset set; gallery admits no tightening (D-300.35)' },
  // T120 names `gallery.create`: the route's own row, gone since issue #2474. The bus writes
  // are `GalleryService`'s `gallery_item.*` Commands.
  'gallery_item.create': { writes: ['gallery'], reason: 'composite only — adds a gallery item (GalleryService); gallery admits no tightening (D-300.35)' },
  'gallery_item.update': { writes: ['gallery'], reason: 'composite only — changes a gallery item’s order or roles; gallery admits no tightening' },
  'gallery_item.delete': { writes: ['gallery'], reason: 'composite only — removes a gallery item; gallery admits no tightening' },
  'product_attachment.create': { writes: ['attachments'], reason: 'composite only — attaches a file (AttachmentService); attachments admits no tightening' },
  'product_attachment.update': { writes: ['attachments'], reason: 'composite only — changes an attachment’s type, name or order; attachments admits no tightening' },
  'product_attachment.delete': { writes: ['attachments'], reason: 'composite only — removes an attachment; attachments admits no tightening' },
  'CatalogAttributeValueKeyApi.renameValueKey': {
    writes: ['attributeValues.*'],
    reason: 'foreign — re-keys attribute values on the caller’s EntityManager outside the Command Bus (134 D12); it changes no value and no rule may refuse it (D-300.50)',
  },
};

/**
 * Registered writers that write a key they do not project: the duplicate (WP-P2) copies the
 * gallery and the attachments, and the copy to channels copies a gallery alt text or an
 * attachment's texts: composites, which admit no tightening, so no rule can bind them and neither
 * projects them (D-300.35, `field-rules.md` §2). The update and the bulk item project the
 * attribute family since WP-P7b, through `changedAttributeKeys` (T113).
 */
const UNPROJECTED: Readonly<Record<string, readonly ProductFieldKey[]>> = {
  'product.duplicate': ['gallery', 'attachments'],
  'product.scoped_values.copy_to_channels': ['gallery', 'attachments'],
};

/** 3. Commands that write no field of the product field set, each with why. */
const NOT_A_WRITE: Readonly<Record<string, string>> = {
  'product.delete': 'removes the product; no field value is written to it',
  'product.archive': 'sets archivedAt, which is no field of the set (163 FR-010)',
  'product.restore': 'clears archivedAt, which is no field of the set',
  'product.bulk_update.restore': 'the bulk edit’s Restore (spec 193 FR-113): clears archivedAt, which is no field of the set',
  'product.url_redirect.delete': 'removes a redirect row; the URL keys are untouched',
  'sales_channel.product_url_redirects.follow_languages': 'moves redirect rows with the languages of a channel; the URL keys are untouched',
  'product.content.update': 'a Page Builder content attribute, stored in its own table; no member of attributeValues.* (D-300.35)',
  'product.bulk_update.undo': 'an undo restores an admitted state; it is not a writer (FR-113, R-22)',
  'product.bulk_update': 'a bulk edit’s summary entry (issue #2474): writes nothing; each product is written by its own Command',
  'product_link.bulk_create': 'related/cross/up-sell link rows, not a product field',
  'product_link.delete': 'a link row, not a product field',
  'product_link.reorder': 'link order, not a product field',
  'packaging_unit.delete': 'a packaging unit row, not a product field',
  'packaging_unit.reorder': 'packaging unit order, not a product field',
  'packaging_unit.create': 'a packaging unit row, not a product field',
  'packaging_unit.update': 'a packaging unit row, not a product field',
  'grouped_item.add': 'a grouped product’s member row, not a field of the set',
  'grouped_item.update': 'a grouped product’s member row, not a field of the set',
  'grouped_item.delete': 'a grouped product’s member row, not a field of the set',
  'bundle_slot.create': 'a bundle slot row, not a field of the set',
  'bundle_slot.update': 'a bundle slot row, not a field of the set',
  'bundle_slot.delete': 'a bundle slot row, not a field of the set',
  'bundle_option.add': 'a bundle slot option row, not a field of the set',
  'bundle_option.remove': 'a bundle slot option row, not a field of the set',
  'product_variant.create': 'a variant row of a configurable product, not a field of the set',
  'product_variant.update': 'a variant row of a configurable product, not a field of the set',
  'product_variant.delete': 'a variant row of a configurable product, not a field of the set',
  'attribute_set.create': 'an attribute set definition, not a product value',
  'attribute_set.update': 'an attribute set definition, not a product value',
  'attribute_set.delete': 'an attribute set definition, not a product value',
  'attribute_set.assign_attributes': 'an attribute set’s membership, not a product value',
  'attribute_set.unassign_attribute': 'an attribute set’s membership, not a product value',
  'category.create': 'a category, another entity',
  'category.update': 'a category, another entity',
  'category.delete': 'a category, another entity; its product links go with it, not a product write',
  'category.content.update': 'a category’s content, another entity',
  'category.inventory_thresholds.set': 'a category’s stock thresholds, another entity',
  // Feature 214.
  'category.url_keys.set': 'a category’s URL keys, another entity',
  'category.former_spelling.disable': 'a category’s upgrade record row, another entity',
  'category.former_spelling.disable.undo': 'a category’s upgrade record row, another entity',
  'catalog.categories.import': 'imports categories, another entity',
  'catalog.attribute.create': 'an attribute definition, not a product value',
  'catalog.attribute.update': 'an attribute definition, not a product value',
  'catalog.attribute.delete': 'an attribute definition, not a product value',
  'catalog.attribute_option.create': 'an attribute option definition',
  'catalog.attribute_option.update': 'an attribute option definition',
  'catalog.attribute_option.delete': 'an attribute option definition',
  'attachment_type.create': 'an attachment type, another entity',
  'attachment_type.update': 'an attachment type, another entity',
  'attachment_type.delete': 'an attachment type, another entity',
};

const registered = new Set(productFieldSetRegistration.writers.map((writer) => writer.on.action));

describe('every bus write of catalog is classified against the product field set (D-300.49, R-27.8)', () => {
  const result = walk();
  const collected = new Set([...result.actions.keys(), ...result.portMethods]);

  it('reads something, and resolves every action it reads', () => {
    // eslint-disable-next-line no-console -- the floor prints what it read (R-27.8)
    console.info(`[product-writers] collected actions=${result.actions.size} port-methods=${result.portMethods.length}`);
    expect(result.actions.size).toBeGreaterThan(0);
    expect(result.unresolved).toEqual([]);
  });

  it('finds every named audited-write helper, so a renamed helper cannot shrink the walk', () => {
    expect([...result.helpersFound].sort()).toEqual([...AUDITED_WRITE_HELPERS].sort());
  });

  it('finds every named Command wrapper spreading its Command, and names none that is gone', () => {
    expect([...result.wrappersFound].sort()).toEqual(Object.keys(COMMAND_WRAPPERS).sort());
  });

  it('places each collected action and port method in exactly one list', () => {
    const lists = (key: string): string[] =>
      [registered.has(key) ? 'registered' : null, key in LEDGERED ? 'ledgered' : null, key in NOT_A_WRITE ? 'not-a-write' : null].filter(
        (list): list is string => list !== null,
      );
    const unplaced = [...collected].filter((key) => lists(key).length === 0).map((key) => `${key} (${result.actions.get(key) ?? 'port'})`);
    const doubled = [...collected].filter((key) => lists(key).length > 1);
    expect(unplaced).toEqual([]);
    expect(doubled).toEqual([]);
  });

  it('holds no entry the walk did not collect (two-way)', () => {
    const stale = [...registered, ...Object.keys(LEDGERED), ...Object.keys(NOT_A_WRITE)].filter((key) => !collected.has(key));
    expect(stale).toEqual([]);
  });

  it('gives every ledgered and not-a-write entry a reason', () => {
    const reasonless = [...Object.entries(NOT_A_WRITE), ...Object.entries(LEDGERED).map(([key, entry]) => [key, entry.reason] as const)].filter(
      ([, reason]) => reason.trim().length < 20,
    );
    expect(reasonless).toEqual([]);
  });

  it('invites a server-enforced kind on no field a ledgered bus write or an unprojecting writer writes (I-5)', () => {
    const SERVER_KINDS = new Set<string>(['validation', 'requiredWhen', 'writePermission']);
    // A `foreign` entry is a write outside the Command Bus, which XV does not bind (D-300.50,
    // R-27.9 (d)): `renameValueKey` re-keys members of a family that accepts `validation`.
    const busLedgered = Object.entries(LEDGERED).filter(([, entry]) => !entry.reason.startsWith('foreign'));
    const unenforceable = (PRODUCT_FIELD_SET.fields as readonly FieldDeclaration[])
      .filter((field) => field.accepts.some((kind) => SERVER_KINDS.has(kind)) || field.writePermission !== undefined)
      .flatMap((field) => [
        ...busLedgered.filter(([, entry]) => (entry.writes as readonly string[]).includes(field.key)).map(([key]) => `${field.key} ← ${key}`),
        ...Object.entries(UNPROJECTED).filter(([, keys]) => (keys as readonly string[]).includes(field.key)).map(([key]) => `${field.key} ← ${key} (unprojected)`),
      ]);
    expect(unenforceable).toEqual([]);
  });

  it('names only registered writers as unprojecting', () => {
    expect(Object.keys(UNPROJECTED).filter((action) => !registered.has(action))).toEqual([]);
  });

  it('keeps renameValueKey a foreign ledger entry of the family, never a writer, and the only foreign one (T113, D-300.50)', () => {
    const foreign = Object.entries(LEDGERED).filter(([, entry]) => entry.reason.startsWith('foreign'));
    expect(foreign.map(([key, entry]) => [key, entry.writes])).toEqual([['CatalogAttributeValueKeyApi.renameValueKey', ['attributeValues.*']]]);
    expect(collected.has('CatalogAttributeValueKeyApi.renameValueKey')).toBe(true);
    expect(registered.has('CatalogAttributeValueKeyApi.renameValueKey')).toBe(false);
    expect([...registered].filter((action) => /rename/.test(action))).toEqual([]);
  });
});

/**
 * The walk's own probes (R-27.8: it never shrinks silently). A Command whose `action` arrives
 * through an object spread — `{ ...BASE, objectId, run }` — names no `action` property, so it is
 * resolved from the literal's type; one the checker cannot narrow to string literals is
 * unresolved, never skipped.
 */
describe('the walk reads an action an object spread carries', () => {
  function probe(source: string): Walk {
    const dir = mkdtempSync(join(tmpdir(), 'product-writers-probe-'));
    try {
      const file = join(dir, 'probe.ts');
      writeFileSync(file, source, 'utf8');
      return walk([file]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('collects a literal action from the spread', () => {
    const result = probe(
      "const BASE = { action: 'product.spread_probe', objectType: 'product' } as const;\n" +
        "export const command = { ...BASE, objectId: 'p', run: async () => ({ result: 1 }) };\n",
    );
    expect([...result.actions.keys()]).toEqual(['product.spread_probe']);
    expect(result.unresolved).toEqual([]);
  });

  it('records a spread action it cannot narrow as unresolved, with file and line', () => {
    const result = probe(
      "const BASE: { action: string; objectType: string } = { action: 'x', objectType: 'product' };\n" +
        "export const command = { ...BASE, objectId: 'p', run: async () => ({ result: 1 }) };\n",
    );
    expect(result.actions.size).toBe(0);
    expect(result.unresolved).toHaveLength(1);
    expect(result.unresolved[0]).toMatch(/probe\.ts:2: /);
  });

  it('does not take a spread Command parameter on trust outside a listed wrapper', () => {
    const result = probe(
      "export function decorate(command: { action: string; run: () => Promise<unknown> }) {\n" +
        "  return { ...command, run: async () => command.run() };\n}\n",
    );
    expect(result.wrappersFound.size).toBe(0);
    expect(result.unresolved).toHaveLength(1);
  });

  it('leaves an object with a run and no action at all alone: it is not a Command', () => {
    const result = probe("export const task = { name: 'reindex', run: async () => undefined };\n");
    expect(result.actions.size).toBe(0);
    expect(result.unresolved).toEqual([]);
  });
});

/**
 * T113 (WP-P7b, D-300.35, R-27.1) — the update and the bulk edit's item can say which member they
 * changed: `ProductUpdateHookData.changedAttributeKeys` names exactly the attribute codes whose
 * stored value moved, in code-point order, and is `[]` when none did. Each Command is run on an
 * `EntityManager` stand-in holding one product; the attribute-set guards are stubbed, since what
 * they refuse is not the subject here.
 */
describe('ProductUpdateHookData.changedAttributeKeys (T113)', () => {
  const ID = '00000000-0000-4000-8000-0000001932a1';
  const STORED = { material: 'Steel', colour: 'red', tagline: { 'en-US': 'Strong' }, features: ['led'] };

  function stored(): Product {
    return Object.assign(new Product(), {
      id: ID,
      sku: 'SKU-1932',
      slug: 'drill',
      type: 'simple',
      status: 'inactive',
      name: 'Drill',
      description: 'A drill.',
      stockMode: null,
      visibility: 'public',
      attributeValues: structuredClone(STORED),
      allowedOrganizationIds: [],
      attributeSetId: null,
      returnable: true,
      publishFrom: null,
      publishUntil: null,
    });
  }

  /** The Command the service hands the bus for `write`, run on a stand-in `em`, and its hook data. */
  async function hookDataOf(write: (service: CatalogAdminService) => Promise<unknown>): Promise<{ action: string; data: ProductUpdateHookData }> {
    const commands: Array<Command<unknown>> = [];
    const bus = {
      run: async <R>(command: Command<R>): Promise<R> => {
        commands.push(command as Command<unknown>);
        return undefined as R;
      },
    };
    const row = stored();
    const em = {
      findOne: async () => row,
      execute: async (sql: string) => (sql.startsWith('update products set scope_version') ? [{ v: '2' }] : []),
      // Spec 202 (`202-product-visibility-rules`, T049) — `product.update` is hookable for the website
      // rule, so its Command flushes before it reads the status it moved (no rows here).
      flush: async () => undefined,
    } as unknown as EntityManager;
    const service = new CatalogAdminService(() => em, { emit: () => undefined } as never, undefined, undefined, bus as unknown as CommandBus, {
      listAll: async () => [],
    } as never);
    Object.assign(service, { assertAttributeValueKeysAllowed: async () => undefined, assertRequiredAttributesPresent: async () => undefined });
    await write(service);
    const command = commands[0]!;
    const outcome = await command.run({ em } as never);
    return { action: command.action, data: command.hookData!(outcome.result) as ProductUpdateHookData };
  }

  for (const [label, run] of [
    ['product.update', (service: CatalogAdminService, req: UpdateProductRequest) => service.updateProductAudited(ID, req)],
    [PRODUCT_BULK_UPDATE_ITEM_ACTION, (service: CatalogAdminService, req: UpdateProductRequest) => service.updateProductForBulkEdit(ID, req)],
  ] as const) {
    it(`${label}: names exactly the members whose value moved, in code-point order`, async () => {
      const { action, data } = await hookDataOf((service) =>
        run(service, { attributeValues: { tagline: { 'en-US': 'Stronger' }, material: 'Steel', colour: 'blue', features: ['led'] } } as UpdateProductRequest),
      );
      expect(action).toBe(label);
      expect(data.changedAttributeKeys).toEqual(['colour', 'tagline']);
      expect(data.changedFields).toContain('attributeValues');
    });

    it(`${label}: is empty when no member changed`, async () => {
      const { data } = await hookDataOf((service) => run(service, { status: 'active', attributeValues: { material: 'Steel' } } as UpdateProductRequest));
      expect(data.changedAttributeKeys).toEqual([]);
      expect(data.changedFields).toEqual(['status']);
    });
  }

  it('product.update through setAttributeValues: a removed member is a change too', async () => {
    const { data } = await hookDataOf((service) =>
      service.setAttributeValues(ID, async (current) => {
        const { colour: _colour, ...rest } = current;
        return { ...rest, finish: 'matte' };
      }),
    );
    expect(data.changedAttributeKeys).toEqual(['colour', 'finish']);
  });

  it('compares values canonically: a language map re-sent with its keys reordered is no change, a real change still is', () => {
    const before = { tagline: { 'en-US': 'Strong', 'pl-PL': 'Mocna' }, spec: { size: { w: 1, h: 2 }, tags: ['a', 'b'] } };
    expect(changedAttributeKeysOf(before, { tagline: { 'pl-PL': 'Mocna', 'en-US': 'Strong' }, spec: { tags: ['a', 'b'], size: { h: 2, w: 1 } } })).toEqual([]);
    expect(changedAttributeKeysOf(before, { tagline: { 'pl-PL': 'Mocniejsza', 'en-US': 'Strong' }, spec: { tags: ['b', 'a'], size: { h: 2, w: 1 } } })).toEqual([
      'spec',
      'tagline',
    ]);
  });
});
