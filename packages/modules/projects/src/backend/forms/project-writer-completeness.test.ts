/**
 * `specs/193-admin-form-extensions/` D-300.49 (research R-27.8) — the writers
 * of the project field set are complete, derived from `projects`' own sources.
 *
 * The seal's `accepts-unenforceable` sees registrations, not sources: it
 * refuses a server-enforced kind only when **no** registered writer lists the
 * key, and cannot see a Command that was never registered. So this test walks
 * every action `projects`' backend hands the Command Bus, whatever its
 * `objectType`, and puts each in exactly one of three lists:
 *
 * 1. a registered writer (`projectFieldSetRegistration`);
 * 2. ledgered: an unregistered writer of the set, with the keys it writes —
 *    none of which may invite a server-enforced kind (I-5);
 * 3. not a write of this field set.
 *
 * An action in no list fails; so does an entry of list 2 or 3 the sources no
 * longer hold (the two-way residue rule, `specs/conventions/check-estate.md`),
 * an `action` the walk cannot resolve (with its file and line), and a walk
 * that collected nothing. The published ports' methods whose first parameter
 * is an `EntityManager` write on the caller's transaction, outside any
 * Command: each must be ledgered `foreign` with its reason.
 *
 * The walk is `crm`'s (WP-E4), copied: a module's tests are its own, and the
 * walk moves to `@endora-commerce/test-kit` once every owner has one.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PROJECT_FIELD_SET, SERVER_ENFORCED_OVERRIDES } from '@endora-commerce/contracts';
import { projectFieldSetRegistration } from './project-field-set.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND = join(SRC, 'backend');
const PORTS = join(SRC, 'ports');

/**
 * The audited-write helpers whose first argument is an object literal naming
 * the action. `projects` has none: every Command is a literal handed to the
 * bus or built by a `make…Command` factory. The test fails if a listed helper
 * no longer exists.
 */
const AUDITED_WRITE_HELPERS = [] as const;

/**
 * The wrappers that rebuild a Command from one they were handed
 * (`{ ...command, run }`): the action is the handed Command's, collected where
 * that literal is written. The test fails if a listed wrapper no longer exists.
 * `withCallerOptions` is the platform's since issue #1961
 * (`@endora-commerce/platform/commands`) and spreads the Command it is handed
 * without rebuilding `run`: it is not in these sources, and the action is
 * collected where its call sites build the Command.
 */
const COMMAND_WRAPPERS = [] as const;

/** Audit rows recorded without a bus run: not Commands. */
const AUDIT_ONLY_CALLS = new Set(['auditEmit', 'recordAuditFromContext']);

/**
 * The reason every ledgered writer shares: the set invites presentation kinds
 * only, so `field-rules.md` §2 lets a bus write of its fields stay
 * unregistered. Widening a field it writes registers it first (D-300.27).
 */
const PRESENTATION_ONLY = 'which accepts no server-enforced kind (D-300.62, D-300.64)';

/** List 2 — unregistered writers of the field set, each with the keys it writes. */
const LEDGERED: Readonly<Record<string, { readonly writes: readonly string[]; readonly reason: string }>> = {
  'projects.project.visibility_set': {
    writes: ['visibility'],
    reason: `The visibility half of the admin PATCH; writes \`visibility\`, ${PRESENTATION_ONLY}. Not hookable.`,
  },
  'projects.project.viewers_set': {
    writes: ['viewerIds'],
    reason: `The listed-people half of the admin PATCH; writes \`viewerIds\`, ${PRESENTATION_ONLY}. Not hookable.`,
  },
  'projects.project.organizations_set': {
    writes: ['organizationIds'],
    reason: `\`PUT …/organizations\`, the parent of one add or remove per Organization; writes \`organizationIds\`, ${PRESENTATION_ONLY}.`,
  },
  'projects.project.organization_add': {
    writes: ['organizationIds'],
    reason: `One Organization of a set written whole; writes \`organizationIds\`, ${PRESENTATION_ONLY}. Hookable, and no form saves through it.`,
  },
  'projects.project.organization_remove': {
    writes: ['organizationIds'],
    reason: `One Organization of a set written whole; writes \`organizationIds\`, ${PRESENTATION_ONLY}. Hookable, and no form saves through it.`,
  },
  // The eighth D-300.62 writer (#2058 review): it inserts into
  // `project_organizations` and `project_viewers` on the survivor.
  'projects.project.merge.structure': {
    writes: ['organizationIds', 'viewerIds'],
    reason: `A Project merge's structure batch unions the loser's Organizations and listed people into the survivor (its Members too, which are no key); writes \`organizationIds\` and \`viewerIds\`, ${PRESENTATION_ONLY}.`,
  },
  'projects.project.merge.finalize': {
    writes: ['title', 'description', 'value', 'startOn', 'visibility'],
    reason: `A Project merge's finalize writes the operator's choices onto the survivor; every key it writes is presentation only, ${PRESENTATION_ONLY}. Widening one needs the D-300.28 pattern (the start as a writer of the outcome).`,
  },
  'projects.project.merge_reassign_organization': {
    writes: ['organizationIds'],
    reason: `An Organization merge re-points a Project's Organization at the survivor; writes \`organizationIds\`, ${PRESENTATION_ONLY}.`,
  },
};

/** List 3 — the Commands that write no field of the set, each with its reason. */
const NOT_A_WRITE: Readonly<Record<string, string>> = {
  'projects.project.custom_fields_update': 'Writes the custom-field bag, which is no key of the set (D0); no route hands it `extensions`, so it is no writer (D-300.64).',
  'projects.project.member_set': 'The Members and their Roles, a list of records with a route of its own.',
  'projects.project.organization_role_set': 'An Organization’s role on the Project (223 FR-028), a column of the pair and no field of the set.',
  'projects.project.delete': 'Removes the Project; writes no value.',
  'projects.project.stage_move': 'Moves the current Stage, which is the workflow’s and no field of the set.',
  'projects.project.close': 'Sets the outcome, the workflow’s and no field of the set.',
  'projects.project.reopen': 'Clears the outcome, the workflow’s and no field of the set.',
  'projects.project.stage_create': 'A Stage, its own entity.',
  'projects.project.stage_update': 'A Stage, its own entity.',
  'projects.project.stage_delete': 'A Stage, its own entity.',
  'projects.project.stage_reorder': 'The Stages’ order.',
  'projects.project.moves_set': 'The workflow’s permitted moves.',
  'projects.project.stage_tasks_set': 'A Stage’s Stage Task definitions.',
  'projects.project.stage_tasks_retry': 'A Stage entry’s Stage Tasks.',
  'projects.project.stage_tasks_failed': 'Records that a Stage entry’s Stage Tasks failed.',
  'projects.project.link_add': 'A linked record row.',
  'projects.project.link_remove': 'A linked record row.',
  'projects.project.note_update': 'A note, its own entity (custom fields of its own, #2005).',
  'projects.project.note_delete': 'A note, its own entity.',
  'projects.project.attachment_add': 'An attachment, its own entity.',
  'projects.project.attachment_remove': 'An attachment, its own entity.',
  'projects.project.merge.start': 'Records the merge and the operator’s choices; the survivor is written at finalize.',
  'projects.project.merge.resume': 'Merge control.',
  'projects.project.merge.cancel': 'Merge control.',
  'projects.project.merge_reassign': 'A Project merge moves the loser’s links, comments, attachments, references and read markers.',
  'projects.project.note_add': 'A note, its own entity (custom fields of its own, #2005).',
  'projects.project.message_add': 'A message, its own entity.',
  'projects.template.create': 'A Template, its own entity.',
  'projects.template.archive': 'A Template, its own entity.',
  'projects.template.restore': 'A Template, its own entity.',
  'projects.template.save': 'A Template, its own entity.',
  'projects.template.duplicate': 'A Template, its own entity.',
  'projects.role.create': 'A Project Role, a dictionary entry.',
  'projects.role.update': 'A Project Role, a dictionary entry.',
  'projects.role.delete': 'A Project Role, a dictionary entry.',
  'projects.role.archive': 'A Project Role, a dictionary entry.',
  'projects.role.restore': 'A Project Role, a dictionary entry.',
  'projects.loss_reason.create': 'A loss reason, a dictionary entry.',
  'projects.loss_reason.update': 'A loss reason, a dictionary entry.',
  'projects.loss_reason.delete': 'A loss reason, a dictionary entry.',
  'projects.loss_reason.archive': 'A loss reason, a dictionary entry.',
  'projects.loss_reason.restore': 'A loss reason, a dictionary entry.',
  'projects.organization_role.create': 'An Organization role, a dictionary entry.',
  'projects.organization_role.update': 'An Organization role, a dictionary entry.',
  'projects.organization_role.delete': 'An Organization role, a dictionary entry.',
  'projects.organization_role.archive': 'An Organization role, a dictionary entry.',
  'projects.organization_role.restore': 'An Organization role, a dictionary entry.',
  'projects.stage_alert.claim': 'A Stage deadline alert’s delivery state.',
  'projects.stage_alert.record': 'A Stage deadline alert’s delivery state.',
  'projects.stage_alert.release': 'A Stage deadline alert’s delivery state.',
  'projects.stage_alert.expire': 'A Stage deadline alert’s delivery state.',
};

/** Port methods on the caller's `EntityManager`, outside any Command (`foreign`). */
const FOREIGN_PORT_METHODS: Readonly<Record<string, string>> = {};

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

function sourceFiles(root: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(root, { recursive: true }) as string[];
  } catch {
    return [];
  }
  return entries
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('.testing.ts') && !file.endsWith('.d.ts'))
    .map((file) => join(root, file))
    .sort();
}

interface Walk {
  readonly actions: Map<string, string[]>;
  readonly unresolved: string[];
  readonly helpersSeen: Set<string>;
  readonly wrappersSeen: Set<string>;
  readonly portMethods: string[];
}

const nameOf = (name: ts.PropertyName | ts.MemberName | undefined): string | undefined =>
  name === undefined ? undefined : ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;

const propName = (property: ts.ObjectLiteralElementLike): string | undefined =>
  ts.isSpreadAssignment(property) ? undefined : nameOf(property.name);

/** The name of the function, method or arrow-bound const `node` sits in. */
function enclosingName(node: ts.Node): string | undefined {
  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)) return nameOf(current.name);
    if ((ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && ts.isVariableDeclaration(current.parent)) {
      return nameOf(current.parent.name as ts.Identifier);
    }
  }
  return undefined;
}

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return nameOf(callee.name);
  return undefined;
}

/**
 * Every string literal an object literal anywhere in the sources gives the
 * property `name` — the call sites of a parameter-borne action
 * (`DictionaryService`'s `definition.actionPrefix`, set by the role and the
 * loss-reason services).
 */
function propertyLiterals(files: readonly string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))) {
        const name = nameOf(node.name);
        if (name !== undefined) out.set(name, new Set([...(out.get(name) ?? []), node.initializer.text]));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

/**
 * The string-literal union a property is declared with
 * (`actionPrefix: 'projects.role' | 'projects.loss_reason'`), per property
 * name, from every interface and type literal in the sources.
 */
function propertyUnions(files: readonly string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isPropertySignature(node) && node.type !== undefined) {
        const name = nameOf(node.name);
        const members = ts.isUnionTypeNode(node.type) ? node.type.types : [node.type];
        const literals = members.map((member) =>
          ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal) ? member.literal.text : null,
        );
        if (name !== undefined && literals.every((literal) => literal !== null)) {
          out.set(name, new Set([...(out.get(name) ?? []), ...(literals as string[])]));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((value) => b.has(value));

function walk(): Walk {
  const assigned = propertyLiterals(sourceFiles(BACKEND));
  const unions = propertyUnions(sourceFiles(BACKEND));
  const actions = new Map<string, string[]>();
  const unresolved: string[] = [];
  const helpersSeen = new Set<string>();
  const wrappersSeen = new Set<string>();
  const portMethods: string[] = [];

  for (const file of sourceFiles(BACKEND)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const where = (node: ts.Node): string =>
      `${relative(SRC, file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    const constants = new Map<string, ts.Expression>();
    const collectConstants = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
        const list = node.parent;
        if (ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0) constants.set(node.name.text, node.initializer);
      }
      ts.forEachChild(node, collectConstants);
    };
    collectConstants(source);
    // Names bound by destructuring (`const { actionPrefix } = this.definition`),
    // resolved through what the sources assign to that property.
    const destructured = new Map<string, string>();
    const collectBindings = (node: ts.Node): void => {
      if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && ts.isObjectBindingPattern(node.parent)) {
        destructured.set(node.name.text, node.propertyName === undefined ? node.name.text : (nameOf(node.propertyName as ts.PropertyName) ?? node.name.text));
      }
      ts.forEachChild(node, collectBindings);
    };
    collectBindings(source);

    const record = (action: string, node: ts.Node): void => {
      actions.set(action, [...(actions.get(action) ?? []), where(node)]);
    };
    /** Every string `expression` can be, or `null` when the walk cannot tell. */
    const resolve = (expression: ts.Expression, depth = 0): string[] | null => {
      if (depth > 8) return null;
      if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return [expression.text];
      if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
        return resolve(expression.expression, depth + 1);
      }
      if (ts.isConditionalExpression(expression)) {
        const whenTrue = resolve(expression.whenTrue, depth + 1);
        const whenFalse = resolve(expression.whenFalse, depth + 1);
        return whenTrue === null || whenFalse === null ? null : [...whenTrue, ...whenFalse];
      }
      if (ts.isTemplateExpression(expression)) {
        let values: string[] = [expression.head.text];
        for (const span of expression.templateSpans) {
          const parts = resolve(span.expression, depth + 1);
          if (parts === null) return null;
          values = values.flatMap((prefix) => parts.map((part) => `${prefix}${part}${span.literal.text}`));
        }
        return values;
      }
      if (ts.isIdentifier(expression)) {
        const bound = constants.get(expression.text);
        if (bound !== undefined) return resolve(bound, depth + 1);
        // A destructured name resolves through the definition object
        // literals that give its property a value, held to the property's
        // literal-union type: a prefix in the type and in no definition, or
        // the reverse, leaves it unresolved (R-31.1).
        const property = destructured.get(expression.text);
        const values = property === undefined ? undefined : assigned.get(property);
        const declared = property === undefined ? undefined : unions.get(property);
        if (values === undefined || values.size === 0 || declared === undefined || !sameSet(values, declared)) return null;
        return [...values].sort();
      }
      return null;
    };
    const collectAction = (literal: ts.ObjectLiteralExpression, node: ts.Node): void => {
      const property = literal.properties.find(
        (candidate): candidate is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
          (ts.isPropertyAssignment(candidate) || ts.isShorthandPropertyAssignment(candidate)) && propName(candidate) === 'action',
      );
      if (property === undefined) {
        unresolved.push(`${where(node)}: a Command literal names no action`);
        return;
      }
      const expression = ts.isPropertyAssignment(property) ? property.initializer : property.name;
      const values = resolve(expression);
      if (values === null) unresolved.push(`${where(property)}: cannot resolve the action '${expression.getText(source)}'`);
      else for (const value of values) record(value, property);
    };

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (name !== undefined && AUDIT_ONLY_CALLS.has(name)) return;
        if (name !== undefined && (AUDITED_WRITE_HELPERS as readonly string[]).includes(name)) {
          helpersSeen.add(name);
          const first = node.arguments[0];
          if (first !== undefined && ts.isObjectLiteralExpression(first)) collectAction(first, first);
          else if (first !== undefined) unresolved.push(`${where(first)}: '${name}' is handed an action the walk cannot read`);
        }
      }
      if (ts.isObjectLiteralExpression(node)) {
        const isCommand = node.properties.some((property) => propName(property) === 'run');
        if (isCommand) {
          const hasAction = node.properties.some((property) => propName(property) === 'action');
          const spreads = node.properties.some(ts.isSpreadAssignment);
          const wrapper = enclosingName(node);
          if (!hasAction && spreads && wrapper !== undefined && (COMMAND_WRAPPERS as readonly string[]).includes(wrapper)) {
            wrappersSeen.add(wrapper);
          } else if (hasAction || node.properties.some((property) => propName(property) === 'objectType')) {
            collectAction(node, node);
          } else if (spreads) {
            unresolved.push(`${where(node)}: a Command rebuilt from another outside a listed wrapper`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  // The published ports' methods whose first parameter is an `EntityManager`.
  for (const file of sourceFiles(PORTS)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if ((ts.isMethodSignature(node) || ts.isPropertySignature(node) || ts.isMethodDeclaration(node)) && node.name !== undefined) {
        const fn = ts.isPropertySignature(node) && node.type !== undefined && ts.isFunctionTypeNode(node.type) ? node.type : node;
        const first = 'parameters' in fn ? (fn.parameters as ts.NodeArray<ts.ParameterDeclaration>)[0] : undefined;
        if (first?.type !== undefined && /\bEntityManager\b/.test(first.type.getText(source))) {
          portMethods.push(nameOf(node.name) ?? node.name.getText(source));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { actions, unresolved, helpersSeen, wrappersSeen, portMethods };
}

// ---------------------------------------------------------------------------

const SERVER_KINDS = new Set<string>(SERVER_ENFORCED_OVERRIDES);
const found = walk();
const registered = new Set(projectFieldSetRegistration.writers.map((writer) => writer.on.action));

describe('the project field set’s writers are complete (D-300.49)', () => {
  it('collects every action projects hands the bus, and resolves each', () => {
    // eslint-disable-next-line no-console -- the floor: how much the walk saw (R-27.8)
    console.info(`[project-writers] collected: actions=${found.actions.size} portMethods=${found.portMethods.length}`);
    expect(found.unresolved).toEqual([]);
    expect(found.actions.size + found.portMethods.length).toBeGreaterThan(0);
    expect(found.actions.has('projects.project.create')).toBe(true);
  });

  it('still finds every listed audited-write helper and Command wrapper', () => {
    expect([...found.helpersSeen].sort()).toEqual([...AUDITED_WRITE_HELPERS].sort());
    expect([...found.wrappersSeen].sort()).toEqual([...COMMAND_WRAPPERS].sort());
  });

  it('puts every action in exactly one list', () => {
    const unlisted: string[] = [];
    const twice: string[] = [];
    for (const [action, sites] of found.actions) {
      const lists = [registered.has(action), action in LEDGERED, action in NOT_A_WRITE].filter(Boolean).length;
      if (lists === 0) unlisted.push(`${action} (${sites.join(', ')})`);
      if (lists > 1) twice.push(action);
    }
    expect(unlisted, 'an action in no list: a writer to register, ledger, or a Command that writes no field').toEqual([]);
    expect(twice).toEqual([]);
  });

  it('lists nothing the sources no longer hold', () => {
    const stale = [...registered, ...Object.keys(LEDGERED), ...Object.keys(NOT_A_WRITE)].filter((action) => !found.actions.has(action));
    expect(stale).toEqual([]);
    const staleForeign = Object.keys(FOREIGN_PORT_METHODS).filter((method) => !found.portMethods.includes(method));
    expect(staleForeign).toEqual([]);
  });

  it('has no published port sources today, so the port half below collects nothing by construction', () => {
    // `projects` publishes its ports' contracts from `@endora-commerce/contracts`,
    // and their implementations live under `src/backend/services/` (walked above
    // as Commands). The day a `src/ports/` appears this fails, and the
    // collection below starts to bite.
    expect(existsSync(PORTS)).toBe(false);
    expect(found.portMethods).toEqual([]);
  });

  it('ledgers every EntityManager-first port method as foreign, with its reason', () => {
    expect(found.portMethods.filter((method) => !(method in FOREIGN_PORT_METHODS))).toEqual([]);
  });

  it('ledgers the eight writers of D-300.62 (D-300.64, #2058 review)', () => {
    expect(Object.keys(LEDGERED).sort()).toEqual([
      'projects.project.merge.finalize',
      'projects.project.merge.structure',
      'projects.project.merge_reassign_organization',
      'projects.project.organization_add',
      'projects.project.organization_remove',
      'projects.project.organizations_set',
      'projects.project.viewers_set',
      'projects.project.visibility_set',
    ]);
  });

  it('resolves the dictionaries’ template-literal actions through each definition’s prefix, every branch', () => {
    for (const prefix of ['projects.role', 'projects.loss_reason', 'projects.organization_role']) {
      for (const suffix of ['create', 'update', 'delete', 'archive', 'restore']) {
        expect(found.actions.has(`${prefix}.${suffix}`), `${prefix}.${suffix}`).toBe(true);
      }
    }
  });

  it('registers exactly the create and the edit (D-300.64)', () => {
    expect([...registered].sort()).toEqual(['projects.project.create', 'projects.project.update']);
  });

  it('gives no field an unregistered writer writes a server-enforced kind (I-5)', () => {
    const fields = new Map(PROJECT_FIELD_SET.fields.map((field) => [field.key as string, field]));
    for (const [action, entry] of Object.entries(LEDGERED)) {
      expect(entry.reason.trim(), action).not.toBe('');
      for (const key of entry.writes) {
        const field = fields.get(key);
        expect(field, `${action} writes '${key}', which is no key of the set`).toBeDefined();
        expect(field!.accepts.filter((kind) => SERVER_KINDS.has(kind)), `${action} writes '${key}'`).toEqual([]);
      }
    }
    for (const [action, reason] of Object.entries(NOT_A_WRITE)) expect(reason.trim(), action).not.toBe('');
  });
});
