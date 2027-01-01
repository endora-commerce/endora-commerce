/**
 * `specs/193-admin-form-extensions/` WP-E1, T122 (D-300.49, R-27.8) — writer completeness for the
 * organization field set, **derived** from `organizations`' sources.
 *
 * The seal refuses a server-enforced kind only when **no** registered writer lists the key
 * (`accepts-unenforceable`); it cannot see a Command nobody registered. So this test walks
 * `organizations`' `src/backend/**` and `src/ports/**` (tests excluded) and collects every action
 * handed to the Command Bus, whatever its `objectType`:
 *
 * - the `action` of every object literal that is a Command (an `action` beside a `run`);
 * - the first argument of the named audited-write helpers ({@link AUDITED_WRITE_HELPERS});
 * - an `action` bound to a parameter, resolved through every call site in these sources and its
 *   default; both branches of a ternary; a named constant; a property of a constant whose type is
 *   a string literal (`ORGANIZATION_PERSONAL_PROVISION_RULE_CHECK.action`);
 * - an `action` an object spread carries into a literal with a `run` (`{ ...BASE, run }`), read from
 *   the literal's type — unresolved, never skipped, when the type is not string literals.
 *
 * `auditEmit` and `recordAuditFromContext` are excluded: they record audit rows without a bus run.
 * So is an audit-log `record` / `recordWithin` call, whose argument has no `run`. (The admin member
 * panel's `customer_account.admin_create` row was one until #2470; the personal-organisation
 * scrub was one until #2039; it is the Command `organization.anonymized` now.) It also collects the
 * methods of `organizations`' published ports (`src/ports/`) whose first parameter is an
 * `EntityManager` — a write on the caller's transaction, in no Command.
 *
 * Each collected action or port method is in exactly one of four lists, each entry with its
 * reason: a registered writer (`ctx.fieldSets`), ledgered (an unregistered writer of the set, with
 * the keys it writes, none of which may invite a server-enforced kind — I-5), not a write of
 * this field set, or an erasure (`organizationFieldSetRegistration.erasures`, T134, D-300.54: a
 * write of the set that constitution 4.7.0 XV exempts from every narrowed rule, with the keys it
 * writes and why it is one). An action in none fails; an entry the walk did not collect fails (two-way); an
 * action the walk cannot resolve fails with its file and line; and so does an empty walk.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ORGANIZATION_FIELD_SET, SERVER_ENFORCED_OVERRIDES, type FieldDeclaration } from '@endora-commerce/contracts';
import { organizationFieldSetRegistration } from './organization-field-set.js';

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BACKEND = join(PACKAGE, 'src', 'backend');
const PORTS = join(PACKAGE, 'src', 'ports');

/** The owner's audited-write helpers: the action is their first argument. */
const AUDITED_WRITE_HELPERS = [] as const;
/**
 * Functions that hand back the Command they are given, with something added: the spread of their
 * Command parameter carries an action already collected where that Command was built. Listed by
 * name with why, and held to exist, so a new wrapper is a decision rather than a skip.
 */
const COMMAND_WRAPPERS: Readonly<Record<string, string>> = {
  // `withCallerOptions` is the platform's since issue #1961 (`@endora-commerce/platform/commands`): it is
  // not in these sources, and its call sites hand it a Command built where its action is collected.
};
/**
 * Factories of an action ref whose first argument is the action: `X.action`, where `X` is a
 * constant this factory built, resolves to that argument. Held to be met, so a renamed factory
 * cannot leave a ref unresolved by accident.
 */
const ACTION_REF_FACTORIES = ['hookableAction'] as const;
/** Calls that record an audit row without a bus run. */
const AUDIT_ONLY_CALLS = new Set(['auditEmit', 'recordAuditFromContext']);

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourcesUnder(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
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
  /** Factories named in {@link ACTION_REF_FACTORIES} through whose ref an action was resolved. */
  readonly refFactoriesFound: ReadonlySet<string>;
  /** Sites whose action could not be resolved to a string, as `file:line: text`. */
  readonly unresolved: readonly string[];
}

/** Walk `organizations`' sources, or — for the walk's own probes — the files given. */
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
  const refFactoriesFound = new Set<string>();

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
      // `REF.action`, where `REF` is a constant an action-ref factory built: its first argument.
      const bound = symbolOf(expr.expression)?.valueDeclaration;
      if (
        expr.name.text === 'action' &&
        bound &&
        ts.isVariableDeclaration(bound) &&
        bound.initializer &&
        ts.isCallExpression(bound.initializer) &&
        ts.isIdentifier(bound.initializer.expression) &&
        (ACTION_REF_FACTORIES as readonly string[]).includes(bound.initializer.expression.text) &&
        bound.initializer.arguments[0] !== undefined
      ) {
        refFactoriesFound.add(bound.initializer.expression.text);
        return resolve(bound.initializer.arguments[0], depth + 1);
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

  return { actions, portMethods: portMethods.sort(), helpersFound, wrappersFound, refFactoriesFound, unresolved };
}

type OrganizationFieldKey = (typeof ORGANIZATION_FIELD_SET.fields)[number]['key'];

/**
 * 2. Unregistered writers of the field set, with the keys each writes and why it stays
 * unregistered. While a key is written here, it accepts presentation kinds only (I-5):
 * `field-rules.md` §2 lets a bus write of a field that accepts no server-enforced kind stay
 * unregistered, as D-300.62 confirmed for `crm`; registering it rule-check-only (D-300.27) is the
 * route when a case asks for a rule on its field.
 */
const LEDGERED: Readonly<Record<string, { readonly writes: readonly OrganizationFieldKey[]; readonly reason: string }>> = {
  'organization.approved': {
    writes: ['status'],
    reason: 'Moderation moves `status`, which accepts no server-enforced kind; the moderation service is its one writer (#1468).',
  },
  'organization.rejected': {
    writes: ['status'],
    reason: 'Moderation moves `status`, which accepts no server-enforced kind; the moderation service is its one writer (#1468).',
  },
  'organization.blocked': {
    writes: ['status'],
    reason: 'Moderation moves `status`, which accepts no server-enforced kind; the moderation service is its one writer (#1468).',
  },
  'organization.unblocked': {
    writes: ['status'],
    reason: 'Moderation moves `status`, which accepts no server-enforced kind; the moderation service is its one writer (#1468).',
  },
  'organization.set_parent': {
    writes: ['parentId'],
    reason: 'A hierarchy move writes `parentId` (and the subtree paths), which accepts no server-enforced kind.',
  },
  'organization.move': {
    writes: ['parentId'],
    reason: 'A hierarchy move writes `parentId` (and the subtree paths), which accepts no server-enforced kind.',
  },
  'organization.tax_id.change': {
    writes: ['taxId'],
    reason: 'Corrects `taxId` in place; its hook data never carries the tax ID (R-9), so `taxId` accepts presentation kinds only.',
  },
  'organization.sales_channels.set': {
    writes: ['salesChannelIds'],
    reason: 'Replaces the channel assignment, `salesChannelIds`, which accepts no server-enforced kind (feature 154).',
  },
  'organization.merge.structure': {
    writes: ['salesChannelIds', 'parentId'],
    reason: 'A merge batch unions the loser’s channels into the survivor’s and moves the loser’s children under it; neither field accepts a server-enforced kind (192 FR-041).',
  },
};

/** 3. Commands that write no field of the organization field set, each with why. */
const NOT_A_WRITE: Readonly<Record<string, string>> = {
  'organization.delete': 'Soft-deletes the Organization (`deletedAt`); no field value is written.',
  // Issue #2146 — the single-owner rule of a personal Organization, read on the caller's
  // transaction; it reads and row-locks a legacy Organization, and writes nothing.
  'PersonalOrganizationProvisionApi.assertMembershipAllowedWithin':
    'Reads the Organization (and locks a legacy one `for update`); no field value is written.',
  // Issue #1966 — the reads `customer_accounts`' Commands make on their own transaction.
  'PersonalOrganizationProvisionApi.organizationWithin':
    'Reads the Organization (and share-locks its row when asked); no field value is written.',
  'PersonalOrganizationProvisionApi.isOwnPersonalOrganizationWithin':
    'Reads the Organization’s recorded owner; no field value is written.',
  'PersonalOrganizationProvisionApi.predefinedRoleIdWithin': 'Reads a role row, another entity; nothing is written.',
  'PersonalOrganizationProvisionApi.findRoleWithin': 'Reads a role row, another entity; nothing is written.',
  'organization.set_credit_mode': 'Writes `creditInheritanceMode`, which is no field of the set.',
  'organization.allow_lists_replace': 'The product and category allow-list rows, not a field of the set.',
  'organization.allow_list_patch': 'The product and category allow-list rows, not a field of the set.',
  'organization.sales_rep_assign': 'A sales-representative assignment row, another entity.',
  'organization.sales_rep_unassign': 'A sales-representative assignment row, another entity.',
  'organization.tax_id_scope.set': 'The platform’s tax-ID scope policy row, not an Organization.',
  'organization.merge.cancel': 'The merge record’s state; nothing on either Organization changes (192 FR-011).',
  // `specs/191-membership-join-requests/` — a join request is its own record; the approval's move
  // of the account is `customer_accounts`' child Command, and no Organization column is written.
  'organization.join_request.create': 'A join-request row; the target Organization is only locked (191 R-15).',
  'organization.join_request.submit': 'The join request’s state and routing (191 R-12).',
  'organization.join_request.approve': 'The join request’s state and placement; the target and the placement are only locked (191 R-28).',
  'organization.join_request.reject': 'The join request’s state and reason.',
  'organization.join_request.withdraw': 'The join request’s state.',
  'organization.join_request.expire': 'The join request’s state.',
  'organization.join_request.erase_texts': 'The join request’s free texts (191 R-19).',
  'organization.email_verified':
    'The verification token’s consumption; the account’s stamp and the join request’s submit are child Commands, and the Organization is only read (#2128).',
  'organization.merge.resume': 'The merge record’s state and its failed step; nothing on either Organization changes (192 FR-008).',
  'organization.moderation.record_evaluation':
    'A moderation evaluation row, another entity; the approval it may apply is its child `organization.approved`, ledgered above (188).',
  'organization_invitation.create': 'An invitation row, another entity.',
  'organization_invitation.revoke': 'An invitation row, another entity.',
  // Issue #2470 — two writes that recorded their entry by hand until they became Commands.
  'organization.invite_accept': 'The invitation’s consumption, another entity; the account is `customer_accounts`’ own Command.',
  'organization.tax_id_validation':
    'A validation history row and the VAT summary and legal name, none of which is a field of the set (feature 026).',
  'organization_role.create': 'An Organization role definition, another entity.',
  'organization_role.update': 'An Organization role definition, another entity.',
  'organization_role.delete': 'An Organization role definition, another entity.',
};

/**
 * 4. The erasures the registration declares (T134, D-300.54; constitution 4.7.0 XV): the keys each
 * writes, and why it is one. The test holds this list and `organizationFieldSetRegistration.erasures`
 * to the same actions.
 */
const ERASURES: Readonly<Record<string, { readonly writes: readonly OrganizationFieldKey[]; readonly reason: string }>> = {
  'organization.anonymized': {
    writes: ['name', 'registeredAddress', 'orderConfirmationEmails'],
    reason:
      'The retention sweep’s scrub of a personal organisation with no live member (#2039): it overwrites the ' +
      'name and the address lines and empties the recipients, to meet the retention obligation. Constitution ' +
      '4.7.0 XV exempts it from every narrowed rule; it stays a Command Bus write, audited (D-300.54).',
  },
};

const registered = new Set(organizationFieldSetRegistration.writers.map((writer) => writer.on.action));
const erasures = new Set((organizationFieldSetRegistration.erasures ?? []).map((erasure) => erasure.action));

describe('every bus write of organizations is classified against the organization field set (D-300.49, R-27.8)', () => {
  const result = walk();
  const collected = new Set([...result.actions.keys(), ...result.portMethods]);

  it('reads something, and resolves every action it reads', () => {
    // eslint-disable-next-line no-console -- the floor prints what it read (R-27.8)
    console.info(`[organization-writers] collected actions=${result.actions.size} port-methods=${result.portMethods.length}`);
    expect(result.actions.size).toBeGreaterThan(0);
    expect(result.actions.has('organization.create')).toBe(true);
    expect(result.unresolved).toEqual([]);
  });

  it('finds every named audited-write helper, so a renamed helper cannot shrink the walk', () => {
    expect([...result.helpersFound].sort()).toEqual([...AUDITED_WRITE_HELPERS].sort());
  });

  it('finds every named Command wrapper spreading its Command, and names none that is gone', () => {
    expect([...result.wrappersFound].sort()).toEqual(Object.keys(COMMAND_WRAPPERS).sort());
  });

  it('resolves an action through every named action-ref factory, and names none that is gone', () => {
    expect([...result.refFactoriesFound].sort()).toEqual([...ACTION_REF_FACTORIES].sort());
  });

  it('collects no EntityManager-first port method that writes: the one co-transactional port runs its write on the bus', () => {
    // `PersonalOrganizationProvisionApi.provisionFor` takes the caller's Command context, not a
    // bare `EntityManager`, and writes through `organization.personal.provision` as a child
    // Command — collected above as a registered rule-check-only writer (D-300.31). The day a port
    // method takes an `EntityManager` first, it lands here and must be ledgered `foreign` — or,
    // like issue #2146's read-only `assertMembershipAllowedWithin`, placed in `NOT_A_WRITE`.
    // Issue #1966 added four more, all reads on the caller's transaction.
    expect(result.portMethods).toEqual([
      'PersonalOrganizationProvisionApi.assertMembershipAllowedWithin',
      'PersonalOrganizationProvisionApi.findRoleWithin',
      'PersonalOrganizationProvisionApi.isOwnPersonalOrganizationWithin',
      'PersonalOrganizationProvisionApi.organizationWithin',
      'PersonalOrganizationProvisionApi.predefinedRoleIdWithin',
    ]);
    expect(result.portMethods.every((key) => key in NOT_A_WRITE)).toBe(true);
    expect(result.actions.has('organization.personal.provision')).toBe(true);
  });

  it('places each collected action and port method in exactly one list', () => {
    const lists = (key: string): string[] =>
      [
        registered.has(key) ? 'registered' : null,
        key in LEDGERED ? 'ledgered' : null,
        key in NOT_A_WRITE ? 'not-a-write' : null,
        erasures.has(key) ? 'erasure' : null,
      ].filter(
        (list): list is string => list !== null,
      );
    const unplaced = [...collected].filter((key) => lists(key).length === 0).map((key) => `${key} (${result.actions.get(key) ?? 'port'})`);
    const doubled = [...collected].filter((key) => lists(key).length > 1);
    expect(unplaced, 'an action in no list: a writer to register, ledger, or a Command that writes no field').toEqual([]);
    expect(doubled).toEqual([]);
  });

  it('holds no entry the walk did not collect (two-way)', () => {
    const stale = [...registered, ...erasures, ...Object.keys(LEDGERED), ...Object.keys(NOT_A_WRITE)].filter((key) => !collected.has(key));
    expect(stale).toEqual([]);
  });

  it('gives every ledgered, not-a-write and erasure entry a reason', () => {
    const reasonless = [
      ...Object.entries(NOT_A_WRITE),
      ...Object.entries(LEDGERED).map(([key, entry]) => [key, entry.reason] as const),
      ...Object.entries(ERASURES).map(([key, entry]) => [key, entry.reason] as const),
    ].filter(
      ([, reason]) => reason.trim().length < 20,
    );
    expect(reasonless).toEqual([]);
  });

  it('justifies every erasure the registration declares, and declares every one it justifies (T134, D-300.54)', () => {
    expect([...erasures].sort()).toEqual(Object.keys(ERASURES).sort());
    const keys = new Set<string>(ORGANIZATION_FIELD_SET.fields.map((field) => field.key));
    const outside = Object.entries(ERASURES).flatMap(([action, entry]) =>
      entry.writes.filter((key) => !keys.has(key)).map((key) => `${action} lists '${key}', which is no field of the set`),
    );
    expect(outside).toEqual([]);
  });

  it('invites a server-enforced kind on no field a ledgered writer writes (I-5)', () => {
    const SERVER_KINDS = new Set<string>(SERVER_ENFORCED_OVERRIDES);
    const fields = new Map((ORGANIZATION_FIELD_SET.fields as readonly FieldDeclaration[]).map((field) => [field.key, field]));
    const unenforceable = Object.entries(LEDGERED).flatMap(([action, entry]) =>
      entry.writes
        .filter((key) => {
          const field = fields.get(key);
          return field === undefined || field.accepts.some((kind) => SERVER_KINDS.has(kind)) || field.writePermission !== undefined;
        })
        .map((key) => `${key} ← ${action}`),
    );
    expect(unenforceable).toEqual([]);
  });
});

/**
 * The walk's own probes (R-27.8: it never shrinks silently). A Command whose `action` arrives
 * through a parameter is resolved through its call sites and its default; one it cannot resolve
 * is reported with its file and line, never skipped.
 */
describe('the walk reads a parameter-borne action, and refuses one it cannot resolve', () => {
  function probe(source: string): Walk {
    const dir = mkdtempSync(join(tmpdir(), 'organization-writers-probe-'));
    try {
      const file = join(dir, 'probe.ts');
      writeFileSync(file, source, 'utf8');
      return walk([file]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('resolves an action parameter through every call site and both ternary branches', () => {
    const result = probe(
      "function make(action: string) { return { action, objectType: 'organization', run: async () => ({ result: 1 }) }; }\n" +
        "export const a = make('organization.probe_a');\n" +
        "export const b = (flag: boolean) => make(flag ? 'organization.probe_b' : 'organization.probe_c');\n",
    );
    expect([...result.actions.keys()].sort()).toEqual(['organization.probe_a', 'organization.probe_b', 'organization.probe_c']);
    expect(result.unresolved).toEqual([]);
  });

  it('records an action it cannot resolve as unresolved, with file and line', () => {
    const result = probe(
      "export function make(action: string) {\n  return { action, objectType: 'organization', run: async () => ({ result: 1 }) };\n}\n" +
        'export const made = (input: { action: string }) => make(input.action);\n',
    );
    expect(result.actions.size).toBe(0);
    expect(result.unresolved).toHaveLength(1);
    expect(result.unresolved[0]).toMatch(/probe\.ts:2: /);
  });
});
