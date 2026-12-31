/**
 * `specs/193-admin-form-extensions/` D-300.49 (research R-27.8) — writer
 * completeness for the `customer_account` field set, **derived** from this
 * module's sources.
 *
 * `accepts-unenforceable` refuses a server-enforced kind only when no
 * registered writer lists the key: the seal sees registrations, and a Command
 * that was never registered is invisible to it. So this test walks every
 * Command `customer_accounts` runs and classifies each action into one of four
 * lists, each entry with a reason:
 *
 * 1. a registered writer (`customerAccountFieldSetRegistration.writers`);
 * 2. ledgered: an unregistered writer of the set, with the keys it writes and
 *    why it is not registered;
 * 3. not a write of this field set;
 * 4. an erasure (`customerAccountFieldSetRegistration.erasures`, T128,
 *    D-300.54): a write of the set that constitution 4.7.0 XV exempts from
 *    every narrowed rule, with the keys it writes and why it is one.
 *
 * An action in none of them fails, an entry in lists 2 to 4 the walk no longer
 * finds fails (the two-way residue rule of `specs/conventions/check-estate.md`),
 * and an action the walk cannot resolve to a string fails with its file and
 * line, so the walk cannot shrink silently. And because a ledgered writer is
 * one no rule can bind, every key it writes must accept no server-enforced
 * kind: that is I-5 for the writes the seal cannot see.
 *
 * Collected, whatever their `objectType`: the `action` of every object literal
 * that is a Command (an `action` property beside `run`) — a string literal, a
 * named constant, both branches of a ternary, or a parameter resolved through
 * its function's call sites in these sources and its default — and the first
 * argument of the audited-write helpers listed below. Not collected:
 * `recordAuditFromContext` and `auditEmit` records, which are audit rows with
 * no bus run (they carry no `run`). Port methods: every method of a published
 * port under `src/ports/` whose first parameter is an `EntityManager`, each
 * ledgered with a reason (since issue #3755, `consentProofArchivePort.archive`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CUSTOMER_ACCOUNT_FIELD_SET, SERVER_ENFORCED_OVERRIDES } from '@endora-commerce/contracts';
import { customerAccountFieldSetRegistration } from './customer-account-field-set.js';

const HERE = dirname(fileURLToPath(import.meta.url));
/** `src/backend`, the owner's backend sources. */
const BACKEND = resolve(HERE, '..');
const PACKAGE = resolve(BACKEND, '../..');
const PORTS = resolve(BACKEND, '../ports');

/**
 * The owner's named audited-write helpers, whose first argument is an action.
 *
 * `customer_accounts` has none since `specs/191-membership-join-requests/`
 * T026 deleted `#writeOrganization`: the lifecycle port's two Organization
 * moves now run the membership Command `customer_account.organization.change`
 * (list 3), and since issue #2474 the password change, the reset and
 * `attach_organization` are Commands too (list 3). No off-bus audit call is
 * left.
 */
const AUDITED_WRITE_HELPERS: readonly string[] = [];

/**
 * List 2 — unregistered writers of the set: the keys each writes, and why no rule may bind it.
 * Empty since T128: the one entry, `customer_account.anonymized`, is an erasure now (list 4).
 */
const LEDGERED: Readonly<Record<string, { readonly writes: readonly string[]; readonly reason: string }>> = {};

/**
 * List 4 — the erasures the registration declares: the keys each writes, and why it is one. The
 * test holds this list and `customerAccountFieldSetRegistration.erasures` to the same actions.
 */
const ERASURES: Readonly<Record<string, { readonly writes: readonly string[]; readonly reason: string }>> = {
  'customer_account.anonymized': {
    writes: ['email', 'firstName', 'lastName'],
    reason:
      'the retention sweep’s scrub of a deleted account once its restore window has passed: it ' +
      'overwrites the e-mail and both names to meet the retention obligation. Constitution 4.7.0 XV ' +
      'exempts it from every narrowed rule; it stays a Command Bus write, audited (D-300.54).',
  },
};

/** List 3 — Commands of this module that write no field of the set. */
const NOT_A_FIELD_SET_WRITE: Readonly<Record<string, string>> = {
  'customer_account.blocked': 'writes the block columns and reason',
  'customer_account.unblocked': 'clears the block columns',
  'customer_account.deleted': 'sets deletedAt (the soft delete)',
  'customer_account.restored': 'clears deletedAt',
  'customer_account.group_assigned': 'writes customerGroupId',
  'customer_account.email_verified': 'writes emailVerifiedAt',
  'customer_account.set_preferred_language': 'writes preferredLanguage',
  'customer_account.history_redaction_recorded':
    'writes historyRedactionVersion, the redaction rules version; an erasure of the manifest’s `erasureActions` (issue #3585)',
  'customer_account.set_subtree_rollup': 'writes subtreeRollupEnabled',
  'customer_account.change_role': 'writes organizationRoleId',
  'customer_account.promote_organization_admin': 'writes organizationRoleId',
  'customer_account.remove_member': 'soft-deletes the membership (deletedAt)',
  'customer_account.organization.change': 'writes organizationId and organizationRoleId (the membership move)',
  'communication_consent.grant': 'writes a communication consent, not the account (specs/215-product-reviews)',
  'communication_consent.withdraw': 'ends a communication consent, not the account (specs/215-product-reviews)',
  'communication_consent.email_sent': 'dates the last e-mail sent under a consent, not the account (specs/215-product-reviews)',
  'communication_consent_proof.lookup': 'records a search of the proof archive and writes nothing (issue #3020)',
  'communication_consent_proof.expired': 'deletes a proof of an anonymised account, not an account (issue #3020)',
  'customer_account.password_reset_requested': 'writes a password-reset token, not the account (issue #2474)',
  'customer_account.change_password': 'writes passwordHash and passwordSetAt, and retires reset tokens (issue #2474)',
  'customer_account.password_reset': 'writes passwordHash and passwordSetAt, and consumes reset tokens (issue #2474)',
  'customer_account.attach_organization': 'writes organizationId and organizationRoleId (the deprecated attach, issue #2474)',
  'customer_account.register_standalone':
    'writes no account row; its child `customer_account.create`, a registered writer, writes the set (D-300.96)',
  'customer_account.register_social':
    'writes no account row; its child `customer_account.create`, a registered writer, writes the set (D-300.96)',
  'customer_group.upsert': 'a customer group, not an account',
  'customer_group.delete': 'a customer group, not an account',
};

const SERVER_KINDS = new Set<string>(SERVER_ENFORCED_OVERRIDES);

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

interface Source {
  readonly path: string;
  readonly file: ts.SourceFile;
}

interface Walked {
  readonly actions: ReadonlyMap<string, readonly string[]>;
  readonly unresolved: readonly string[];
  readonly missingHelpers: readonly string[];
}

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return /\.ts$/.test(name) && !/\.(test|testing|spec)\.ts$/.test(name) && !name.endsWith('.d.ts') ? [path] : [];
  });
}

function parse(path: string, text: string): Source {
  return { path, file: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS) };
}

function propertyName(name: ts.PropertyName | ts.BindingName | undefined): string | undefined {
  if (name === undefined) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

function where(source: Source, node: ts.Node): string {
  const { line } = source.file.getLineAndCharacterOfPosition(node.getStart(source.file));
  return `${relative(PACKAGE, source.path)}:${line + 1}`;
}

/** The function a parameter belongs to, by the name its callers use. */
function functionName(fn: ts.SignatureDeclaration): string | undefined {
  if (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) return propertyName(fn.name);
  if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent)) return propertyName(fn.parent.name);
  if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isPropertyAssignment(fn.parent)) return propertyName(fn.parent.name);
  return undefined;
}

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

function forEachDeep(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => forEachDeep(child, visit));
}

function walk(sources: readonly Source[]): Walked {
  const actions = new Map<string, string[]>();
  const unresolved: string[] = [];
  const calls: { source: Source; call: ts.CallExpression }[] = [];
  for (const source of sources) {
    forEachDeep(source.file, (node) => {
      if (ts.isCallExpression(node)) calls.push({ source, call: node });
    });
  }

  const note = (action: string, at: string): void => {
    actions.set(action, [...(actions.get(action) ?? []), at]);
  };

  /** Every string `expr` can be, or `null` where the walk cannot say. */
  const resolveExpression = (source: Source, expr: ts.Expression, seen: Set<ts.Node>): string[] | null => {
    if (seen.has(expr)) return null;
    seen.add(expr);
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [expr.text];
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
      return resolveExpression(source, expr.expression, seen);
    }
    if (ts.isConditionalExpression(expr)) {
      const whenTrue = resolveExpression(source, expr.whenTrue, seen);
      const whenFalse = resolveExpression(source, expr.whenFalse, seen);
      return whenTrue === null || whenFalse === null ? null : [...whenTrue, ...whenFalse];
    }
    if (ts.isIdentifier(expr)) return resolveIdentifier(source, expr, seen);
    return null;
  };

  const resolveIdentifier = (source: Source, id: ts.Identifier, seen: Set<ts.Node>): string[] | null => {
    // The nearest binding of the name, walking out from the use.
    for (let scope: ts.Node | undefined = id.parent; scope !== undefined; scope = scope.parent) {
      if (ts.isFunctionLike(scope)) {
        const index = scope.parameters.findIndex((parameter) => propertyName(parameter.name) === id.text);
        if (index !== -1) return resolveParameter(scope, index, seen);
      }
      let bound: ts.Expression | null | undefined;
      scope.forEachChild((child) => {
        if (bound !== undefined || !ts.isVariableStatement(child)) return;
        for (const declaration of child.declarationList.declarations) {
          if (propertyName(declaration.name) === id.text) {
            const isConst = (child.declarationList.flags & ts.NodeFlags.Const) !== 0;
            bound = isConst && declaration.initializer !== undefined ? declaration.initializer : null;
          }
        }
      });
      if (bound === null) return null;
      if (bound !== undefined) return resolveExpression(source, bound, seen);
    }
    return null;
  };

  const resolveParameter = (fn: ts.SignatureDeclaration, index: number, seen: Set<ts.Node>): string[] | null => {
    const name = functionName(fn);
    const parameter = fn.parameters[index]!;
    const out: string[] = [];
    const owner = sources.find((candidate) => candidate.file === fn.getSourceFile())!;
    if (parameter.initializer !== undefined) {
      const fallback = resolveExpression(owner, parameter.initializer, seen);
      if (fallback === null) return null;
      out.push(...fallback);
    }
    const sites = name === undefined ? [] : calls.filter(({ call }) => calleeName(call) === name);
    for (const { source, call } of sites) {
      const argument = call.arguments[index];
      if (argument === undefined) continue;
      const values = resolveExpression(source, argument, seen);
      if (values === null) return null;
      out.push(...values);
    }
    return out.length === 0 ? null : out;
  };

  for (const source of sources) {
    forEachDeep(source.file, (node) => {
      if (!ts.isObjectLiteralExpression(node)) return;
      const members = node.properties;
      const action = members.find((member) => propertyName(member.name) === 'action');
      const hasRun = members.some((member) => propertyName(member.name) === 'run');
      if (action === undefined || !hasRun) return;
      const expr = ts.isPropertyAssignment(action)
        ? action.initializer
        : ts.isShorthandPropertyAssignment(action)
          ? action.name
          : undefined;
      const values = expr === undefined ? null : resolveExpression(source, expr, new Set());
      if (values === null) unresolved.push(where(source, action));
      else for (const value of values) note(value, where(source, action));
    });
  }

  const missingHelpers: string[] = [];
  for (const helper of AUDITED_WRITE_HELPERS) {
    const sites = calls.filter(({ call }) => calleeName(call) === helper);
    if (sites.length === 0) missingHelpers.push(helper);
    for (const { source, call } of sites) {
      const first = call.arguments[0];
      const values = first === undefined ? null : resolveExpression(source, first, new Set());
      if (values === null) unresolved.push(where(source, call));
      else for (const value of values) note(value, where(source, call));
    }
  }
  return { actions, unresolved, missingHelpers };
}

/** Published-port methods whose first parameter is an `EntityManager` (writes on the caller's unit of work). */
function portMethodsOnEntityManager(): string[] {
  if (!existsSync(PORTS)) return [];
  const out: string[] = [];
  for (const path of sourcesUnder(PORTS)) {
    const source = parse(path, readFileSync(path, 'utf8'));
    forEachDeep(source.file, (node) => {
      if (!(ts.isMethodSignature(node) || ts.isMethodDeclaration(node))) return;
      const first = node.parameters[0];
      if (first?.type !== undefined && /\bEntityManager\b/.test(first.type.getText(source.file))) {
        out.push(`${propertyName(node.name) ?? '?'} (${where(source, node)})`);
      }
    });
  }
  return out;
}

/** Published-port methods on the caller's `EntityManager`, none of which writes the field set. */
const PORT_METHODS_NOT_A_FIELD_SET_WRITE: Record<string, string> = {
  archive:
    'Issue #3755 — `consentProofArchivePort.archive` writes `customer_communication_consent_proofs`, another ' +
    'module’s consents handed over for proof; no field of a customer account.',
};

const walked = walk(sourcesUnder(BACKEND).map((path) => parse(path, readFileSync(path, 'utf8'))));

// ---------------------------------------------------------------------------
// The walk is held to itself first
// ---------------------------------------------------------------------------

describe('the writer walk (D-300.49)', () => {
  const sample = (text: string): Walked => walk([parse(join(BACKEND, 'sample.ts'), text)]);

  it('resolves a literal, a named constant, both branches of a ternary, and a parameter through its call sites and default', () => {
    const found = sample(`
      const SAVE = 'thing.save';
      function command(action: string, flag: boolean) { return { action, objectType: 'thing', run: async () => ({}) }; }
      function withDefault(action = 'thing.default') { return { action, run: async () => ({}) }; }
      command('thing.create', true);
      command(SAVE, false);
      const a = { action: 'thing.literal', run: async () => ({}) };
      const b = { action: flag ? 'thing.archive' : 'thing.restore', run() { return {}; } };
      withDefault();
      const audit = recordAuditFromContext(log, em, { action: 'thing.audit_row', objectType: 'thing' });
    `);
    expect([...found.actions.keys()].sort()).toEqual([
      'thing.archive',
      'thing.create',
      'thing.default',
      'thing.literal',
      'thing.restore',
      'thing.save',
    ]);
    expect(found.unresolved).toEqual([]);
  });

  it('fails with the file and line where an action cannot be resolved', () => {
    const found = sample(`
      function build(action: string) { return { action, run: async () => ({}) }; }
      const c = { action: computeAction(), run: async () => ({}) };
    `);
    expect(found.unresolved).toEqual([expect.stringMatching(/sample\.ts:2$/), expect.stringMatching(/sample\.ts:3$/)]);
  });
});

// ---------------------------------------------------------------------------
// customer_accounts' Commands against the field set
// ---------------------------------------------------------------------------

describe('every Command customer_accounts runs is classified against the customer_account field set (D-300.49)', () => {
  const registered = new Set(customerAccountFieldSetRegistration.writers.map((writer) => writer.on.action));
  const erasures = new Set((customerAccountFieldSetRegistration.erasures ?? []).map((erasure) => erasure.action));
  const collected = new Set(walked.actions.keys());

  it('resolves every action it collects, and finds every listed helper', () => {
    expect(walked.unresolved).toEqual([]);
    expect(walked.missingHelpers).toEqual([]);
  });

  it('collects something: a walk that finds nothing proves nothing', () => {
    const ports = portMethodsOnEntityManager();
    // eslint-disable-next-line no-console -- the read is the test's population, as a check prints its own.
    console.log(`[customer_account writers] read: actions=${collected.size} port-methods=${ports.length}`);
    expect(collected.size + ports.length).toBeGreaterThan(0);
  });

  it('places every collected action in exactly one list', () => {
    const lists = (action: string): string[] =>
      [
        registered.has(action) ? 'registered' : null,
        action in LEDGERED ? 'ledgered' : null,
        action in NOT_A_FIELD_SET_WRITE ? 'not-a-write' : null,
        erasures.has(action) ? 'erasure' : null,
      ].filter((list): list is string => list !== null);
    const misplaced = [...collected]
      .sort()
      .map((action) => ({ action, lists: lists(action), at: walked.actions.get(action) }))
      .filter((entry) => entry.lists.length !== 1);
    expect(misplaced).toEqual([]);
  });

  it('finds the Command of every registered writer, and of every ledger entry (no stale entry)', () => {
    const stale = [...registered, ...erasures, ...Object.keys(LEDGERED), ...Object.keys(NOT_A_FIELD_SET_WRITE)].filter(
      (action) => !collected.has(action),
    );
    expect(stale).toEqual([]);
  });

  it('gives every ledger entry a reason', () => {
    for (const [action, entry] of Object.entries(LEDGERED)) expect(entry.reason.trim(), action).not.toBe('');
    for (const [action, reason] of Object.entries(NOT_A_FIELD_SET_WRITE)) expect(reason.trim(), action).not.toBe('');
    for (const [action, entry] of Object.entries(ERASURES)) expect(entry.reason.trim(), action).not.toBe('');
  });

  it('justifies every erasure the registration declares, and declares every one it justifies (T128, D-300.54)', () => {
    expect([...erasures].sort()).toEqual(Object.keys(ERASURES).sort());
    const keys = new Set<string>(CUSTOMER_ACCOUNT_FIELD_SET.fields.map((field) => field.key));
    const outside = Object.entries(ERASURES).flatMap(([action, entry]) =>
      entry.writes.filter((key) => !keys.has(key)).map((key) => `${action} lists '${key}', which is no field of the set`),
    );
    expect(outside).toEqual([]);
  });

  it('invites no server-enforced kind on a field an unregistered writer writes (I-5 for the writes the seal cannot see)', () => {
    const keys = new Set(CUSTOMER_ACCOUNT_FIELD_SET.fields.map((field) => field.key));
    const unbound = Object.entries(LEDGERED).flatMap(([action, entry]) =>
      entry.writes.flatMap((key) => {
        const field = CUSTOMER_ACCOUNT_FIELD_SET.fields.find((candidate) => candidate.key === key);
        if (field === undefined) return [`${action} ledgers '${key}', which is no field of the set`];
        const invited = field.accepts.filter((kind) => SERVER_KINDS.has(kind));
        return invited.length === 0 ? [] : [`'${key}' invites ${invited.join(', ')}, and ${action} writes it unbound`];
      }),
    );
    expect(unbound).toEqual([]);
    expect(keys.size).toBeGreaterThan(0);
  });

  it('ledgers every port method that writes on the caller’s EntityManager', () => {
    expect(existsSync(PORTS)).toBe(true);
    const found = portMethodsOnEntityManager().map((method) => method.replace(/ \(.*\)$/, ''));
    expect(found.sort()).toEqual(Object.keys(PORT_METHODS_NOT_A_FIELD_SET_WRITE).sort());
    for (const [method, reason] of Object.entries(PORT_METHODS_NOT_A_FIELD_SET_WRITE)) expect(reason.trim(), method).not.toBe('');
  });
});
