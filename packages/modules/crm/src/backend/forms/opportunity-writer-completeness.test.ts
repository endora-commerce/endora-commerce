/**
 * `specs/193-admin-form-extensions/` D-300.49 (research R-27.8) — the writers
 * of the opportunity field set are complete, derived from `crm`'s own sources.
 *
 * The seal's `accepts-unenforceable` sees registrations, not sources: it
 * refuses a server-enforced kind only when **no** registered writer lists the
 * key, and cannot see a Command that was never registered. So this test walks
 * every action `crm`'s backend hands the Command Bus, whatever its
 * `objectType`, and puts each in exactly one of three lists:
 *
 * 1. a registered writer (`opportunityFieldSetRegistration`);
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
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { OPPORTUNITY_FIELD_SET, SERVER_ENFORCED_OVERRIDES } from '@endora-commerce/contracts';
import { opportunityFieldSetRegistration } from './opportunity-field-set.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND = join(SRC, 'backend');
const PORTS = join(SRC, 'ports');

/**
 * The audited-write helpers whose first argument is an object literal naming
 * the action — `WorkflowConfigService.#configure({ action, objectType, objectId }, write)`.
 * The test fails if a listed helper no longer exists.
 */
const AUDITED_WRITE_HELPERS = ['#configure'] as const;

/**
 * The wrappers that rebuild a Command from one they were handed
 * (`{ ...command, run }`): the action is the handed Command's, collected where
 * that literal is written. The test fails if a listed wrapper no longer exists.
 * `withCallerOptions` is the platform's since issue #1961
 * (`@endora-commerce/platform/commands`) and spreads the Command it is handed
 * without rebuilding `run`: it is not in these sources, and the action is
 * collected where its call sites build the Command.
 */
const COMMAND_WRAPPERS = ['#configure'] as const;

/** Audit rows recorded without a bus run: not Commands. */
const AUDIT_ONLY_CALLS = new Set(['auditEmit', 'recordAuditFromContext']);

/** List 2 — unregistered writers of the field set, each with the keys it writes. */
const LEDGERED: Readonly<
  Record<
    string,
    {
      readonly writes: readonly string[];
      readonly reason: string;
      /**
       * Runs only under the system actor, never for an operator: `writePermission` — asked of an
       * administrator only (FR-043) — cannot bind it, so it is the one server-enforced kind its
       * keys may invite.
       */
      readonly systemOnly?: true;
    }
  >
> = {
  // D-300.62: each writes a field that accepts presentation kinds only, so
  // `field-rules.md` §2 lets it stay unregistered; registering it rule-check-only
  // (D-300.27) is the route when a case asks for a rule on its field.
  'crm.opportunity.assign': {
    writes: ['assignedAdminUserId'],
    reason: 'Writes `assignedAdminUserId`, which accepts no server-enforced kind (D-300.62): the sidebar picker and the port. Not hookable.',
  },
  'crm.opportunity.tag_set': {
    writes: ['tagIds'],
    reason: 'Writes `tagIds`, which accepts no server-enforced kind (D-300.62): replacing the tag set (`PUT …/tags`). Not hookable.',
  },
  'crm.opportunity.follow_quote': {
    writes: ['organizationId', 'customerAccountId', 'assignedAdminUserId'],
    systemOnly: true,
    reason: 'Writes the quote’s buyer, contact and owner onto its Opportunity (`specs/209-quote-led-crm/` research R-07): fields that accept no server-enforced kind (D-300.62); a system write CRM alone makes. Not hookable.',
  },
  'crm.opportunity.merge_reassign': {
    writes: ['organizationId'],
    reason: 'Writes `organizationId`, which accepts no server-enforced kind (D-300.62): an organization merge batch re-points the loser’s Opportunities at the survivor (192 T062).',
  },
};

/** List 3 — the Commands that write no field of the set, each with its reason. */
const NOT_A_WRITE: Readonly<Record<string, string>> = {
  'crm.opportunity.delete': 'Removes the Opportunity with its children; writes no value.',
  // Issue #3914 — an erasure enters no value, so a rule on an entered value has nothing to judge, and none may refuse it.
  'crm.opportunity.erase_personal_texts': 'Clears the description, and cuts an automatic title to the document number, after an anonymisation.',
  'crm.opportunity.erase_decline_reasons': 'Clears reasons in the status history, no field of the set.',
  'crm.opportunity.transition': 'Moves `statusCode`, which is the workflow’s and no field of the set.',
  'crm.opportunity.value_recalculate': 'Writes the derived `computedValue`, no field of the set.',
  'crm.opportunity.propagation_echo': 'A linked Order’s status echoed onto the workflow; `statusCode` only.',
  'crm.opportunity.propagation_skip': 'Records a propagation outcome.',
  'crm.opportunity.propagation_retry': 'Retries a refused Order status change.',
  'crm.opportunity.propagation_dismiss': 'Dismisses a propagation outcome.',
  'crm.opportunity.propagation_record': 'Records a propagation outcome.',
  'crm.opportunity.link_add': 'A linked document row.',
  'crm.opportunity.link_sync_set': 'A linked document’s sync flag.',
  'crm.opportunity.link_remove': 'A linked document row.',
  'crm.opportunity.note_add': 'A note, its own entity (custom fields of its own, #2017).',
  'crm.opportunity.message_add': 'A message, its own entity.',
  'crm.opportunity.note_update': 'A note, its own entity (custom fields of its own, #2017).',
  'crm.opportunity.note_delete': 'A note, its own entity.',
  'crm.opportunity.event_add': 'An Event, its own entity.',
  'crm.opportunity.event_update': 'An Event, its own entity.',
  'crm.opportunity.event_remove': 'An Event, its own entity.',
  'crm.opportunity.attachment_add': 'An attachment, its own entity.',
  'crm.opportunity.attachment_remove': 'An attachment, its own entity.',
  'crm.opportunity_reference.merge_reassign': 'A project merge re-points derived reference rows; the texts are never rewritten.',
  'crm.status.create': 'Workflow configuration.',
  'crm.status.update': 'Workflow configuration.',
  'crm.status.set_initial': 'Workflow configuration.',
  // `specs/224-crm-stalled-opportunities/` — the idle threshold of a status.
  'crm.status.set_stall_threshold': 'Workflow configuration.',
  'crm.status.delete': 'Workflow configuration.',
  'crm.status.reorder': 'Workflow configuration.',
  'crm.status.set_transitions': 'Workflow configuration.',
  'crm.mapping.set': 'Order status mapping configuration.',
  'crm.value_counting.set': 'Value counting configuration.',
  'crm.tag.create': 'A tag definition, not a tagging.',
  'crm.tag.update': 'A tag definition, not a tagging.',
  'crm.tag.delete': 'A tag definition; its taggings go with it by cascade.',
  'crm.event_reminder.expire': 'An Event reminder’s delivery state.',
  'crm.event_reminder.claim': 'An Event reminder’s delivery state.',
  'crm.event_reminder.record': 'An Event reminder’s delivery state.',
  // `specs/224-crm-stalled-opportunities/` — the stall facts and their alert state.
  'crm.opportunity_stall.detect': 'A stall fact about a stay, no field of the set.',
  'crm.opportunity_stall.claim': 'A stall fact’s alert state.',
  'crm.opportunity_stall.record': 'A stall fact’s alert state.',
  // Feature 209 — the quote-led pairing row: which Opportunity a quote has, and its retries.
  'crm.quote_opportunity.claim': 'A quote’s pairing row, no field of the set.',
  'crm.quote_opportunity.record_failure': 'A quote’s pairing row, no field of the set.',
  'crm.quote_opportunity.settle': 'A quote’s pairing row, no field of the set.',
  'crm.quote_opportunity.sweep_claim': 'A quote’s pairing row, no field of the set.',
  'crm.quote_opportunity.reconciled': 'A quote’s pairing row, no field of the set.',
  'crm.quote_opportunity.purge_errors': 'A quote’s pairing row, no field of the set.',
  'crm.quote_trigger.outcome': 'A quote trigger’s outcome row, no field of the set.',
  'crm.quote_trigger_mapping.set': 'The quote trigger mapping, platform configuration.',
  'crm.workflow.seed_quote_led': 'The quote-led stages, mapping and edges, platform configuration.',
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

function walk(): Walk {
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
      if (ts.isIdentifier(expression)) {
        const bound = constants.get(expression.text);
        return bound === undefined ? null : resolve(bound, depth + 1);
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
const registered = new Set(opportunityFieldSetRegistration.writers.map((writer) => writer.on.action));

describe('the opportunity field set’s writers are complete (D-300.49)', () => {
  it('collects every action crm hands the bus, and resolves each', () => {
    // eslint-disable-next-line no-console -- the floor: how much the walk saw (R-27.8)
    console.info(`[opportunity-writers] collected: actions=${found.actions.size} portMethods=${found.portMethods.length}`);
    expect(found.unresolved).toEqual([]);
    expect(found.actions.size + found.portMethods.length).toBeGreaterThan(0);
    expect(found.actions.has('crm.opportunity.create')).toBe(true);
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
    // `crm` publishes its ports' contracts from `@endora-commerce/contracts`, and
    // their implementations live under `src/backend/services/` (walked above as
    // Commands). There is no `src/ports/` to scan for EntityManager-first methods;
    // the day one appears this fails, and the collection below starts to bite.
    expect(existsSync(PORTS)).toBe(false);
    expect(found.portMethods).toEqual([]);
  });

  it('ledgers every EntityManager-first port method as foreign, with its reason', () => {
    expect(found.portMethods.filter((method) => !(method in FOREIGN_PORT_METHODS))).toEqual([]);
  });

  it('gives no field an unregistered writer writes a server-enforced kind (I-5)', () => {
    // D-300.62 confirms the first three; `follow_quote` (`specs/209-quote-led-crm/` T039) is the
    // same kind — a system writer of fields that accept no server-enforced kind — and awaits the
    // checkpoint review's confirmation.
    expect(Object.keys(LEDGERED).sort()).toEqual([
      'crm.opportunity.assign',
      'crm.opportunity.follow_quote',
      'crm.opportunity.merge_reassign',
      'crm.opportunity.tag_set',
    ]);
    const fields = new Map(OPPORTUNITY_FIELD_SET.fields.map((field) => [field.key as string, field]));
    for (const [action, entry] of Object.entries(LEDGERED)) {
      expect(entry.reason.trim(), action).not.toBe('');
      for (const key of entry.writes) {
        const field = fields.get(key);
        expect(field, `${action} writes '${key}', which is no key of the set`).toBeDefined();
        const enforced = field!.accepts.filter(
          (kind) => SERVER_KINDS.has(kind) && !(entry.systemOnly && kind === 'writePermission'),
        );
        expect(enforced, `${action} writes '${key}'`).toEqual([]);
      }
    }
    for (const [action, reason] of Object.entries(NOT_A_WRITE)) expect(reason.trim(), action).not.toBe('');
  });
});
