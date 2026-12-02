/**
 * `@endora-commerce/test-kit/forms` — the owner-side proofs that a field set
 * agrees with the host's write contract, and that its writers project what
 * they write (`expectFieldSetWriters`, T028) (`specs/193-admin-form-extensions/`
 * FR-003, T017; `contracts/field-rules.md` §2).
 *
 * A field set restates, per field, what the host's create and update body
 * schemas already say: the value type, required-ness on create, the core
 * bounds and an enum's options. Composition narrows overrides against the
 * declaration and the admin renders from it, so a declaration that drifts from
 * the schemas promises an operator a rule the API does not hold. Nothing static
 * sees both, so the owner calls this from its own tests.
 *
 * The schemas are read structurally (Zod 4's `_zod.def` / `_zod.bag`), so the
 * kit takes no `zod` dependency: the caller's schemas are the ones it already
 * has.
 */

import { AssertionError } from 'node:assert';
import { isDeepStrictEqual } from 'node:util';
import type {
  AdminFormDeclaration,
  EffectiveFormsResponse,
  FieldDeclaration,
  FieldOverride,
  FieldSetDeclaration,
  FieldValueType,
  FormLayoutOverrideSource,
  ModuleOrigin,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { FormRegistry } from '@endora-commerce/platform/composition';
import type { FieldSetRegistration, FormLayoutRegistry } from '@endora-commerce/platform/kernel';

/** What the helper reads of a Zod 4 schema. Any `z.ZodType` satisfies it. */
export interface ZodSchemaLike {
  readonly _zod: { readonly def: unknown; readonly bag?: unknown; readonly optin?: unknown };
}

export interface FieldSetWriteSchemas {
  /** The host's admin create body schema, a `z.object(…)`. */
  readonly create?: ZodSchemaLike;
  /** The host's admin update body schema, a `z.object(…)`. */
  readonly update?: ZodSchemaLike;
}

/**
 * Where a schema carries a key under another name, per schema: field key →
 * the dotted path of its member (`categories` → `categoryIds`,
 * `attributeValues.*` → `attributes.*`). A host whose keys are not its wire
 * names — the product, whose keys are the editor's `fieldPath` strings
 * (`specs/193-admin-form-extensions/` FR-082) — states the map once and hands
 * it here. A key with no entry is looked up under its own name.
 */
export interface FieldSetSchemaPaths {
  readonly create?: Readonly<Record<string, string>>;
  readonly update?: Readonly<Record<string, string>>;
}

export interface FieldSetMatchOptions {
  readonly paths?: FieldSetSchemaPaths;
}

interface Def {
  readonly type: string;
  readonly innerType?: ZodSchemaLike;
  readonly in?: ZodSchemaLike;
  readonly getter?: () => ZodSchemaLike;
  readonly shape?: Readonly<Record<string, ZodSchemaLike>>;
  readonly element?: ZodSchemaLike;
  readonly valueType?: ZodSchemaLike;
  readonly entries?: Readonly<Record<string, unknown>>;
  readonly values?: readonly unknown[];
  readonly options?: readonly ZodSchemaLike[];
}

interface Bag {
  readonly minimum?: number;
  readonly maximum?: number;
  readonly format?: string;
}

const defOf = (schema: ZodSchemaLike): Def => schema._zod.def as Def;

/** The part of a Zod 4 check's `_zod.def` the bounds are read from. */
interface CheckDef {
  readonly check?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly length?: number;
  readonly value?: unknown;
  readonly inclusive?: boolean;
  readonly format?: string;
}

/**
 * The bounds and format a schema's checks declare, folded tighter-wins.
 *
 * Zod up to 4.5 wrote them into `_zod.bag` as each check attached; from 4.6 a
 * first-party check no longer does, and the classic getters (`.minLength`,
 * `.isInt`, …) fold `_zod.def.checks` instead. The fold here reads the checks
 * and merges whatever the bag still carries, so the kit answers the same over
 * either version — and over `zod/mini` schemas, which carry no getters.
 */
function bagOf(schema: ZodSchemaLike): Bag {
  let minimum: number | undefined;
  let maximum: number | undefined;
  let format: string | undefined;
  const atLeast = (value: unknown): void => {
    if (typeof value === 'number') minimum = minimum === undefined ? value : Math.max(minimum, value);
  };
  const atMost = (value: unknown): void => {
    if (typeof value === 'number') maximum = maximum === undefined ? value : Math.min(maximum, value);
  };
  const def = schema._zod.def as { readonly checks?: readonly ZodSchemaLike[] } & CheckDef;
  // A format schema (`z.int()`, `z.email()`) is its own first check.
  const checks: readonly CheckDef[] = [
    ...(typeof def.check === 'string' ? [def] : []),
    ...(def.checks ?? []).map((check) => check._zod.def as CheckDef),
  ];
  for (const check of checks) {
    switch (check.check) {
      case 'min_length':
      case 'min_size':
        atLeast(check.minimum);
        break;
      case 'max_length':
      case 'max_size':
        atMost(check.maximum);
        break;
      case 'length_equals':
        atLeast(check.length);
        atMost(check.length);
        break;
      case 'greater_than':
        if (check.inclusive === true) atLeast(check.value);
        break;
      case 'less_than':
        if (check.inclusive === true) atMost(check.value);
        break;
      case 'number_format':
      case 'string_format':
        format ??= check.format;
        break;
      default:
        break;
    }
  }
  const legacy = (schema._zod.bag ?? {}) as Bag;
  atLeast(legacy.minimum);
  atMost(legacy.maximum);
  format ??= legacy.format;
  return {
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
    ...(format === undefined ? {} : { format }),
  };
}

/** The wrappers that do not change what a value is. */
const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'readonly', 'catch', 'nonoptional']);

/** A schema that says nothing about the value: `z.unknown()`, `z.any()`, or a transform. */
const UNTYPED = new Set(['unknown', 'any', 'transform']);
const isUntyped = (schema: ZodSchemaLike): boolean => UNTYPED.has(defOf(schema).type);

/**
 * Strip the wrappers that do not change what a value is: optional, nullable,
 * default, readonly, a pipe's input — or its output, when the input does not
 * type the value (`z.preprocess(fn, schema)`, a `z.unknown()` pre-check piped
 * into the schema that parses).
 */
function unwrap(schema: ZodSchemaLike): ZodSchemaLike {
  for (let current = schema, guard = 0; guard < 32; guard += 1) {
    const def = defOf(current);
    if (def.innerType && WRAPPERS.has(def.type)) {
      current = def.innerType;
    } else if (def.type === 'pipe' && def.in) {
      const out = (def as { readonly out?: ZodSchemaLike }).out;
      current = isUntyped(def.in) && out !== undefined ? out : def.in;
    } else if (def.type === 'lazy' && def.getter) {
      current = def.getter();
    } else if (def.type === 'union' && def.options) {
      // `z.union([x, z.null()])` is a nullable `x`.
      const meaningful = def.options.filter((option) => !['null', 'undefined'].includes(defOf(unwrap(option)).type));
      if (meaningful.length !== 1) return current;
      current = meaningful[0]!;
    } else {
      return current;
    }
  }
  return schema;
}

/** The enum vocabulary a schema accepts, or `null` when it is not an enum. */
function zodEnumOptions(schema: ZodSchemaLike): string[] | null {
  const def = defOf(schema);
  if (def.type === 'enum' && def.entries) return Object.values(def.entries).map(String);
  if (def.type === 'literal' && def.values) return def.values.map(String);
  if (def.type === 'union' && def.options) {
    const values: string[] = [];
    for (const option of def.options) {
      const inner = zodEnumOptions(unwrap(option));
      if (inner === null) return null;
      values.push(...inner);
    }
    return values;
  }
  return null;
}

const INTEGER_FORMATS = new Set(['safeint', 'int32', 'uint32']);
const isInteger = (schema: ZodSchemaLike): boolean =>
  defOf(schema).type === 'number' && INTEGER_FORMATS.has(bagOf(schema).format ?? '');

/** Does the (unwrapped) schema hold a value of `type`? `null` when it does, else what it holds. */
function typeMismatch(type: FieldValueType, schema: ZodSchemaLike): string | null {
  const kind = defOf(schema).type;
  // The value is typed by data, not by the schema (an attribute's definition).
  if (UNTYPED.has(kind)) return null;
  const element = (): ZodSchemaLike | null => {
    const inner = defOf(schema).element;
    return kind === 'array' && inner ? unwrap(inner) : null;
  };
  const ok = (() => {
    switch (type) {
      case 'string':
      case 'reference':
        return kind === 'string';
      case 'integer':
        return isInteger(schema);
      case 'decimal':
        // A number, or a decimal string (money and quantities travel as strings).
        return kind === 'number' || kind === 'string';
      case 'boolean':
        return kind === 'boolean';
      case 'date':
      case 'datetime':
        return kind === 'string' || kind === 'date';
      case 'enum':
        return zodEnumOptions(schema) !== null;
      case 'string[]':
      case 'reference[]': {
        const inner = element();
        return inner !== null && defOf(inner).type === 'string';
      }
      case 'enum[]': {
        const inner = element();
        return inner !== null && zodEnumOptions(inner) !== null;
      }
      case 'composite':
        return kind === 'object' || kind === 'record';
    }
  })();
  return ok ? null : kind === 'array' ? `array of ${defOf(element() ?? schema).type}` : kind;
}

/**
 * The member of a union that holds `type`, or the schema itself. A union
 * admits the declared type when one of its members does, and that member's
 * bounds and options are the ones compared — a scoped write is
 * `null | { inherit: true } | value`. A union of literals stays an enum.
 */
function holding(type: FieldValueType, schema: ZodSchemaLike): ZodSchemaLike {
  const def = defOf(schema);
  if (def.type !== 'union' || !def.options) return schema;
  if ((type === 'enum' || type === 'enum[]') && zodEnumOptions(schema) !== null) return schema;
  for (const option of def.options) {
    const member = holding(type, unwrap(option));
    if (typeMismatch(type, member) === null) return member;
  }
  return schema;
}

/** A bound Zod reports but nobody wrote: `z.int()`'s safe-integer range. */
const isImplicit = (value: number | undefined): boolean =>
  value === undefined || Math.abs(value) === Number.MAX_SAFE_INTEGER || !Number.isFinite(value);

function boundsOf(type: FieldValueType, schema: ZodSchemaLike): Record<string, number | undefined> {
  // Length bounds of an array field are its elements' (`FieldDeclaration.bounds`).
  const subject = type.endsWith('[]') ? unwrap(defOf(schema).element ?? schema) : schema;
  const bag = bagOf(subject);
  const kind = defOf(subject).type;
  if (kind === 'string') return { minLength: bag.minimum, maxLength: bag.maximum };
  if (kind === 'number') {
    return { min: isImplicit(bag.minimum) ? undefined : bag.minimum, max: isImplicit(bag.maximum) ? undefined : bag.maximum };
  }
  return {};
}

/** Whether a member admits "no value" on the wire: `null` anywhere in its wrappers, or an array with no minimum. */
function admitsNoValue(member: ZodSchemaLike): boolean {
  let current = member;
  for (let guard = 0; guard < 32; guard += 1) {
    const def = defOf(current);
    if (def.type === 'nullable') return true;
    if (def.type === 'union' && def.options?.some((option) => defOf(unwrap(option)).type === 'null')) return true;
    if (def.innerType && WRAPPERS.has(def.type)) {
      current = def.innerType;
    } else if (def.type === 'pipe' && def.in) {
      const out = (def as { readonly out?: ZodSchemaLike }).out;
      current = isUntyped(def.in) && out !== undefined ? out : def.in;
    } else if (def.type === 'lazy' && def.getter) {
      current = def.getter();
    } else {
      return def.type === 'array' && (bagOf(current).minimum ?? 0) < 1;
    }
  }
  return false;
}

/**
 * Resolve a field key in an object schema: `name`, `attributeValues.color`, or
 * a family `attributeValues.*`. `optional` says whether a create may omit a
 * value: an optional key, a nullable one, an array with no minimum (`[]` is no
 * value, as `isEmpty` reads it), and a family member are not required.
 */
function resolve(key: string, root: ZodSchemaLike): { readonly schema: ZodSchemaLike; readonly optional: boolean } | null {
  let current = unwrap(root);
  let optional = false;
  const segments = key.split('.');
  for (const segment of segments) {
    const def = defOf(current);
    if (segment === '*') {
      if (def.type !== 'record' || !def.valueType) return null;
      current = unwrap(def.valueType);
      optional = true;
      continue;
    }
    const shape = def.type === 'object' ? def.shape : undefined;
    const child = shape && Object.prototype.hasOwnProperty.call(shape, segment) ? shape[segment] : undefined;
    if (!child) return null;
    // A key with a `.default()` / `.prefault()` may be left out of the input:
    // Zod up to 4.5 marks it `optional`, from 4.6 `defaulted`.
    if (child._zod.optin === 'optional' || child._zod.optin === 'defaulted' || admitsNoValue(child)) optional = true;
    current = unwrap(child);
  }
  // A key the schema refuses outright (`z.never()`, as a PATCH refusing a field
  // only another write sets) carries nothing: it is not this schema's field.
  if (defOf(current).type === 'never') return null;
  return { schema: current, optional };
}

function compare(
  field: FieldDeclaration,
  label: 'create' | 'update',
  resolved: { readonly schema: ZodSchemaLike; readonly optional: boolean },
  problems: string[],
): void {
  const at = `'${field.key}' (${label})`;
  const subject = holding(field.type, resolved.schema);
  const mismatch = typeMismatch(field.type, subject);
  if (mismatch !== null) {
    problems.push(`${at}: declared ${field.type}, the schema holds ${mismatch}.`);
    return;
  }
  if (label === 'create' && field.required === resolved.optional) {
    problems.push(
      field.required
        ? `${at}: declared required on create, the create schema makes it optional.`
        : `${at}: declared optional, the create schema makes it required.`,
    );
  }
  // A member the schema leaves untyped states no bound and no options to compare.
  if (isUntyped(subject)) return;
  const actual = boundsOf(field.type, subject);
  const declared = field.bounds ?? {};
  for (const bound of ['minLength', 'maxLength', 'min', 'max'] as const) {
    if (!(bound in actual) && declared[bound] === undefined) continue;
    if (declared[bound] !== actual[bound]) {
      problems.push(`${at}: ${bound} is ${String(declared[bound] ?? 'absent')} in the declaration and ${String(actual[bound] ?? 'absent')} in the schema.`);
    }
  }
  if (field.type === 'enum' || field.type === 'enum[]') {
    const vocabulary = field.type === 'enum[]' ? unwrap(defOf(subject).element ?? subject) : subject;
    const options = [...(zodEnumOptions(vocabulary) ?? [])].sort();
    const declaredOptions = [...(field.options ?? [])].sort();
    if (JSON.stringify(options) !== JSON.stringify(declaredOptions)) {
      problems.push(`${at}: options are [${declaredOptions.join(', ')}] in the declaration and [${options.join(', ')}] in the schema.`);
    }
  }
}

/**
 * Fail unless every field of `set` agrees with the host's write schemas: it is
 * carried by at least one of them, with the declared value type, core bounds
 * and enum options in each that carries it, and — in `create` — required
 * exactly when the declaration says so. Every disagreement is reported at once.
 * Schema keys the set does not declare are not its concern. `options.paths`
 * names where a schema carries a key under another name.
 */
export function expectFieldSetMatchesSchemas(
  set: FieldSetDeclaration,
  schemas: FieldSetWriteSchemas,
  options: FieldSetMatchOptions = {},
): void {
  const given = (['create', 'update'] as const).filter((label) => schemas[label] !== undefined);
  if (given.length === 0) {
    throw new AssertionError({
      message: `expectFieldSetMatchesSchemas('${set.id}'): pass the host's create schema, its update schema, or both.`,
    });
  }
  const problems: string[] = [];
  const keys = new Set(set.fields.map((field) => field.key));
  for (const label of ['create', 'update'] as const) {
    for (const key of Object.keys(options.paths?.[label] ?? {}).sort()) {
      if (!keys.has(key)) problems.push(`paths.${label} names '${key}', which is not a key of the field set.`);
    }
  }
  for (const field of set.fields) {
    let carried = false;
    for (const label of given) {
      const resolved = resolve(options.paths?.[label]?.[field.key] ?? field.key, schemas[label]!);
      if (resolved === null) {
        if (label === 'create' && field.required) {
          problems.push(`'${field.key}' (create): declared required on create, the create schema has no such key.`);
        }
        continue;
      }
      carried = true;
      compare(field, label, resolved, problems);
    }
    if (!carried) problems.push(`'${field.key}': no write schema carries it (${given.join(', ')}).`);
  }
  if (problems.length > 0) {
    throw new AssertionError({
      message:
        `expectFieldSetMatchesSchemas: field set '${set.id}' disagrees with its write schemas (FR-003):\n` +
        problems.map((problem) => `  - ${problem}`).join('\n'),
    });
  }
}

// ---------------------------------------------------------------------------
// The writers (T028, `contracts/field-rules.md` §2, invariant I-5)
// ---------------------------------------------------------------------------

/**
 * What a `derivedInput` writer's case states of its Command's `fieldInput`
 * (issue #2080, D-300.79): the field-set values its Command was built with, as
 * `sent()` must answer them, and values the owner's write schema refuses, which
 * `derive` must throw on.
 */
export interface FieldSetWriterDerivedCase {
  readonly sent: Readonly<Record<string, unknown>>;
  readonly refuses: Readonly<Record<string, unknown>>;
}

/** One writer's Command and a result of its run, to feed `hookData` with. */
export interface FieldSetWriterCase<TResult = unknown> {
  readonly command: Command<TResult>;
  readonly result: TResult;
  /** Required for a writer registered `derivedInput: true`; see {@link FieldSetWriterDerivedCase}. */
  readonly derived?: FieldSetWriterDerivedCase;
}

/** A writer the owner lists and does not exercise here, with the reason (e.g. a buyer-only path, D-300.3). */
export interface FieldSetWriterSkip {
  readonly skip: string;
}

/**
 * Fail unless every writer of `registration` is proven by its Command: there
 * is a case for each writer's action and a writer for each case; the Command
 * is that action's and supplies `hookData` — the bus answers a writer without
 * it with `500 COMMAND_HOOK_DATA_MISSING` — and the writer's projection of that
 * hook data returns every key it lists in `writes`: in `after`, and on an
 * update with a `before` holding them or a `changed` list. A scoped writer
 * projects an array with one entry per saved scope, each held the same way. A
 * family key (`attributeValues.*`) is data-driven and is not asked for.
 *
 * A writer registered `derivedInput: true` is held to what needs no `run`
 * (issue #2080, D-300.79): its Command implements `fieldInput`, `sent()`
 * answers exactly the case's `derived.sent`, every key of it in the field set,
 * and `derive(derived.refuses)` throws. `derive` is called last, because it
 * changes the Command. Whether a derived value reaches the projection's
 * `after` and `changed` needs the Command's `run`, and the owner's Command
 * test proves it. Every problem is reported at once.
 */
export function expectFieldSetWriters(
  registration: FieldSetRegistration,
  commandsByAction: Readonly<Record<string, FieldSetWriterCase<never> | FieldSetWriterCase<unknown> | FieldSetWriterSkip>>,
): void {
  const problems: string[] = [];
  const actions = new Set(registration.writers.map((writer) => writer.on.action));
  for (const action of Object.keys(commandsByAction).sort()) {
    if (!actions.has(action)) problems.push(`'${action}' has a Command here and is not a writer of the field set.`);
  }
  for (const writer of registration.writers) {
    const action = writer.on.action;
    const entry = commandsByAction[action];
    if (entry === undefined) {
      problems.push(`'${action}' is a writer and has no Command here: pass one, or { skip: '<reason>' }.`);
      continue;
    }
    if ('skip' in entry) {
      if (entry.skip.trim().length === 0) problems.push(`'${action}' is skipped with no reason; say why it is not exercised.`);
      continue;
    }
    const { command, result } = entry as FieldSetWriterCase<unknown>;
    if (command.action !== action) {
      problems.push(`'${action}': the Command given runs '${command.action}'.`);
      continue;
    }
    if (typeof command.hookData !== 'function') {
      problems.push(`'${action}': the Command supplies no hookData, which the field-rule check projects (COMMAND_HOOK_DATA_MISSING).`);
      continue;
    }
    projectionProblems(writer, writer.project(command.hookData(result)), problems);
    if (writer.derivedInput === true) derivedInputProblems(registration, writer, entry as FieldSetWriterCase<unknown>, problems);
  }
  if (problems.length > 0) {
    throw new AssertionError({
      message:
        `expectFieldSetWriters: the writers of field set '${registration.set.id}' do not project what they write (I-5):\n` +
        problems.map((problem) => `  - ${problem}`).join('\n'),
    });
  }
}

type FieldSetWriter = FieldSetRegistration['writers'][number];

/** Whether a writer's projection returns every key it lists in `writes`. */
function projectionProblems(writer: FieldSetWriter, projected: unknown, problems: string[]): void {
  const action = writer.on.action;
  const scopes: readonly unknown[] =
    writer.scoped === true ? (Array.isArray(projected) ? projected : []) : Array.isArray(projected) ? [] : [projected];
  if (writer.scoped === true && !Array.isArray(projected)) {
    problems.push(`'${action}' is a scoped writer and its projection is not an array of scopes.`);
    return;
  }
  if (writer.scoped !== true && Array.isArray(projected)) {
    problems.push(`'${action}' is not a scoped writer and its projection is an array.`);
    return;
  }
  if (scopes.length === 0) problems.push(`'${action}' projects no scope.`);
  const literal = writer.writes.filter((key) => !key.endsWith('.*'));
  for (const [index, scope] of scopes.entries()) {
    const at = writer.scoped === true ? `'${action}' (scope ${index})` : `'${action}'`;
    const projection = scope as { readonly before?: unknown; readonly after?: unknown; readonly changed?: unknown };
    const after = projection.after;
    if (typeof after !== 'object' || after === null) {
      problems.push(`${at}: the projection has no after-state.`);
      continue;
    }
    const missing = literal.filter((key) => !Object.prototype.hasOwnProperty.call(after, key));
    if (missing.length > 0) problems.push(`${at}: writes ${missing.map((key) => `'${key}'`).join(', ')}, which the projection does not return in after.`);
    const hasChanged = Array.isArray(projection.changed);
    const before = projection.before;
    if (writer.mode === 'update' && !hasChanged) {
      if (typeof before !== 'object' || before === null) {
        problems.push(`${at}: an update projection returns before or changed; it returns neither.`);
      } else {
        const unknownBefore = literal.filter((key) => !Object.prototype.hasOwnProperty.call(before, key));
        if (unknownBefore.length > 0) problems.push(`${at}: writes ${unknownBefore.map((key) => `'${key}'`).join(', ')}, which the projection does not return in before.`);
      }
    }
  }
}

/** What the kit holds of a `derivedInput` writer's `fieldInput` without running it (D-300.79). */
function derivedInputProblems(registration: FieldSetRegistration, writer: FieldSetWriter, entry: FieldSetWriterCase<unknown>, problems: string[]): void {
  const at = `'${writer.on.action}'`;
  const fieldInput = entry.command.fieldInput;
  const derived = entry.derived;
  if (fieldInput === undefined) problems.push(`${at} is registered derivedInput and its Command has no fieldInput (COMMAND_FIELD_INPUT_MISSING).`);
  if (derived === undefined) problems.push(`${at} is registered derivedInput and its case has no derived: pass { sent, refuses }.`);
  if (fieldInput === undefined || derived === undefined) return;
  const keys = new Set(registration.set.fields.map((field) => field.key));
  const sent = fieldInput.sent();
  for (const key of Object.keys(derived.sent).sort()) {
    if (!Object.prototype.hasOwnProperty.call(sent, key)) problems.push(`${at}: sent() omits '${key}', which the case sent.`);
    else if (!isDeepStrictEqual(sent[key], derived.sent[key])) problems.push(`${at}: sent() answers '${key}' with another value than the case sent.`);
  }
  for (const key of Object.keys(sent).sort()) {
    if (!keys.has(key)) problems.push(`${at}: sent() answers '${key}', which is not a key of the field set.`);
    else if (!Object.prototype.hasOwnProperty.call(derived.sent, key)) problems.push(`${at}: sent() answers '${key}', which the case did not send.`);
  }
  // Last: `derive` changes the Command when it accepts.
  let threw = false;
  try {
    fieldInput.derive(derived.refuses);
  } catch {
    threw = true;
  }
  if (!threw) {
    problems.push(`${at}: derive(${Object.keys(derived.refuses).sort().map((key) => `'${key}'`).join(', ')}) did not throw on values its write schema refuses (FIELD_PROJECTION_INVALID).`);
  }
}

// ---------------------------------------------------------------------------
// A sealed form registry for a module's own tests (WP-L1)
// ---------------------------------------------------------------------------

export interface SealedFormRegistryInput {
  readonly fieldSets: readonly { readonly moduleId: string; readonly set: FieldSetDeclaration }[];
  readonly adminForms: readonly { readonly moduleId: string; readonly form: AdminFormDeclaration }[];
  readonly formOverrides?: readonly { readonly moduleId: string; readonly override: FieldOverride }[];
  /** Every composed module and its origin: the modules a slot key may name. */
  readonly origins: Readonly<Record<string, ModuleOrigin>>;
  /** Each module's transitive dependencies; a module left out depends on nothing. */
  readonly moduleDependencies?: Readonly<Record<string, readonly string[]>>;
  /** The owners' `ctx.fieldSets` registrations, needed by a field that accepts a server-enforced kind. */
  readonly writers?: readonly { readonly moduleId: string; readonly registration: FieldSetRegistration }[];
  /** The hookable actions those writers name. */
  readonly hookableActions?: Parameters<FormRegistry['seal']>[0]['hookableActions'];
  readonly isPresent?: (moduleId: string) => boolean;
  readonly presenceVersion?: () => number;
  readonly operatorLayer?: () => FormLayoutOverrideSource | undefined;
  /** The permission codes the composition declares — those a `writePermission` override may name. */
  readonly permissionCodes?: readonly string[];
  /** What a guarded field's write asks; without it a guarded write fails closed, as in a root with none. */
  readonly permissionChecker?: NonNullable<ConstructorParameters<typeof FormRegistry>[0]>['permissionChecker'];
}

/** What a sealed registry answers a module's test: the operator layer's questions and the effective forms. */
export interface SealedFormRegistry extends FormLayoutRegistry {
  effectiveForms(): Promise<{ readonly response: EffectiveFormsResponse; readonly etag: string }>;
  /**
   * The field-rule check the bus runs first in a writer's transaction, for a module's test that
   * holds its writers to a deployment's tightened rules; `undefined` for an action no field set
   * lists as a writer, or whose field sets carry no rule.
   */
  fieldRuleCheck: FormRegistry['fieldRuleCheck'];
}

/**
 * A form registry sealed over the given declarations, as `composeModules`
 * seals the root's (`specs/193-admin-form-extensions/` WP-L1). A module's own
 * test judges what it asks of `formRegistry` — the operator layer's
 * validation, list, detail and rekeys, and the effective forms over its rows —
 * against the platform's one implementation, without naming the host's
 * `./composition`. Throws what composition would throw.
 */
export function sealedFormRegistry(input: SealedFormRegistryInput): SealedFormRegistry {
  const registry = new FormRegistry({
    ...(input.isPresent === undefined ? {} : { isPresent: input.isPresent }),
    ...(input.presenceVersion === undefined ? {} : { presenceVersion: input.presenceVersion }),
    ...(input.operatorLayer === undefined ? {} : { operatorLayer: input.operatorLayer }),
    ...(input.permissionChecker === undefined ? {} : { permissionChecker: input.permissionChecker }),
  });
  for (const { moduleId, registration } of input.writers ?? []) registry.registerFieldSets(moduleId, [registration]);
  const moduleDependencies: Record<string, readonly string[]> = {};
  for (const moduleId of Object.keys(input.origins)) moduleDependencies[moduleId] = input.moduleDependencies?.[moduleId] ?? [];
  registry.seal({
    fieldSets: input.fieldSets,
    adminForms: input.adminForms,
    formOverrides: input.formOverrides ?? [],
    inputControls: [],
    hookableActions: input.hookableActions ?? [],
    moduleDependencies,
    permissionCodes: [...(input.permissionCodes ?? [])],
    origins: input.origins,
    installedPackageNames: {},
  });
  return registry;
}

