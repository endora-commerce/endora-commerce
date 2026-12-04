import {
  PLATFORM_INPUT_CONTROLS,
  SERVER_ENFORCED_OVERRIDES,
  fieldOverrideKinds,
  isEmptyFieldValue,
  type AdminFormDeclaration,
  type FieldCondition,
  type FieldDeclaration,
  type FieldOverride,
  type FieldOverrideKind,
  type FieldSetDeclaration,
  type FieldValidationTightening,
  type FieldValueType,
  type InputControlDeclaration,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import type { HookableActionOwnership } from '../../commands/hooks/registry.js';
import type { SlotProjectionEntry, SlotProjectionRecord, SlotProjectionSchema } from '../../commands/hooks/types.js';
import {
  FormCompositionError,
  InvalidFormOverrideGrantError,
  PackageFormOverrideNotGrantedError,
  type FormCompositionWarning,
} from './errors.js';
import { formatValidator, isPlatformFormat } from './formats.js';
import { byCodePoint, contradictionOf, mergeValidation, violationsOf, type MergedValidation, type ValidationContribution } from './rules.js';
import type { FieldFormatRegistration, FieldSetRegistration, FieldSetWriter } from './types.js';

/**
 * `FormRegistry.seal` (`specs/193-admin-form-extensions/` FR-021, FR-051,
 * `contracts/field-overrides.md` §3): every composed declaration of a field
 * set, form, override, input control, writer and format is judged against
 * every other, once, before the first boot hook. What one declaration can
 * decide alone was refused by contracts at definition time; this is what needs
 * the whole composition — the other manifests, the origins, the grants, the
 * dependency closure, the permission vocabulary and the writers.
 *
 * Pure and deterministic: inputs are sorted where order could matter, so the
 * same composition seals to the same model — and refuses with the same error —
 * whatever order the modules registered in.
 */

/** What the root derives from the manifests (`formCompositionFrom`). */
export interface FormDeclarationsInput {
  readonly fieldSets: readonly { readonly moduleId: string; readonly set: FieldSetDeclaration }[];
  readonly adminForms: readonly { readonly moduleId: string; readonly form: AdminFormDeclaration }[];
  readonly formOverrides: readonly { readonly moduleId: string; readonly override: FieldOverride }[];
  readonly inputControls: readonly { readonly moduleId: string; readonly control: InputControlDeclaration }[];
  /** Every composed module's `hookableActions`, with its owner. */
  readonly hookableActions: readonly HookableActionOwnership[];
  /** Every composed module's `ruleCheckActions`, with its owner (field-rules.md §2). Absent: none. */
  readonly ruleCheckActions?: readonly { readonly moduleId: string; readonly action: string }[] | undefined;
  /**
   * Every composed module's manifest `erasureActions`, with its module
   * (`specs/189-command-middleware/` D-296.13): the erasures no field set
   * carries. Sealed beside the field sets' `erasures`. Absent: none.
   */
  readonly erasureActions?: readonly { readonly moduleId: string; readonly action: string }[] | undefined;
  /** Each module's transitive manifest dependencies. */
  readonly moduleDependencies: Readonly<Record<string, readonly string[]>>;
  /** Every permission code a composed manifest declares. */
  readonly permissionCodes: readonly string[];
  /**
   * Each composed module's own permission codes (issue #2099): what a slot's
   * `fieldSlotHook({ writePermissions })` code is judged against, with the
   * module's dependency closure (`undeclared-slot-write-permission`). Absent:
   * no module declares any, so every slot write permission is refused.
   */
  readonly permissionsByModule?: Readonly<Record<string, readonly string[]>> | undefined;
  /** The deployment's `formOverrideGrants`, from its `divergence.ts`. */
  readonly formOverrideGrants?: Readonly<Record<string, readonly { readonly moduleId: string; readonly packageName: string; readonly reason: string }[]>> | undefined;
  /**
   * Every composed module's manifest `errorCodes`, with its module (issue
   * #2080): a slot projection's `mismatchCode` is one of its own. Absent: none.
   */
  readonly errorCodes?: readonly { readonly moduleId: string; readonly code: string }[] | undefined;
}

/** {@link FormDeclarationsInput}, plus what only the composer and the modules' registrations supply. */
export interface FormSealInput extends FormDeclarationsInput {
  /** Each composed module's origin, derived by the composer (189 `module-origin.md` §2). */
  readonly origins: Readonly<Record<string, ModuleOrigin>>;
  /** The installed package name of each `package` module. */
  readonly installedPackageNames: Readonly<Record<string, string>>;
  /** `ctx.fieldSets` registrations. */
  readonly writers: readonly {
    readonly moduleId: string;
    readonly set: FieldSetDeclaration;
    readonly writers: readonly FieldSetWriter[];
    readonly erasures?: FieldSetRegistration['erasures'];
    /** D-300.86: the owner's sources of each family's live members; their keys are checked here. */
    readonly familyMembers?: FieldSetRegistration['familyMembers'];
  }[];
  /** `ctx.fieldFormats` registrations. */
  readonly formats: readonly ({ readonly moduleId: string } & FieldFormatRegistration)[];
  /**
   * Each `fieldSlotHook`'s `writePermissions`, forwarded by `ctx.commandHooks`
   * with the actions the hook is on (issue #2099). Absent: none.
   */
  readonly slotWritePermissions?: readonly SlotWritePermissionRegistration[] | undefined;
  /**
   * The slot projections the sealed command-hook registry collected from
   * `fieldSlotHook` (`CommandHookRegistry.slotProjections`, issue #2080). Absent: none.
   */
  readonly projections?: readonly SlotProjectionRecord[] | undefined;
}

/** One `fieldSlotHook`'s `writePermissions`, as `ctx.commandHooks` forwards it. */
export interface SlotWritePermissionRegistration {
  readonly moduleId: string;
  /** The hookable actions the hook is on. */
  readonly actions: readonly string[];
  /** Local key → permission code. */
  readonly writePermissions: Readonly<Record<string, string>>;
}

/** One slot key's write permission on one field set, as the effective forms serve it. */
export interface SealedSlotWritePermission {
  readonly moduleId: string;
  /** The module-local key; the wire key is `<moduleId>.<key>`. */
  readonly key: string;
  readonly writePermission: string;
}

/** One override, resolved against its field set. */
export interface SealedOverride {
  readonly moduleId: string;
  readonly origin: ModuleOrigin;
  readonly override: FieldOverride;
  /** The live key (an alias resolved) or the family member it targets. */
  readonly fieldKey: string;
  readonly field: FieldDeclaration;
  /** The forms its presentation kinds apply to: `forms`, or every form of the set that shows the field. */
  readonly forms: readonly string[];
  readonly kinds: readonly FieldOverrideKind[];
  /** The module of its `control`, when the control is a module's (`null` for a platform control). */
  readonly controlModuleId: string | null;
}

/**
 * One module's server-enforced contribution to one field: what the field-rule
 * check holds a write to while every module in `requires` is present.
 */
export interface RuleContribution {
  readonly moduleId: string;
  /** The declaring module, and the module of a format it relies on. */
  readonly requires: readonly string[];
  readonly validation?: FieldValidationTightening | undefined;
  readonly requiredWhen?: FieldCondition | undefined;
  readonly writePermission?: string | undefined;
  /** `platform.integer` on a decimal field: a whole number only (`input-controls.md` §2). */
  readonly wholeNumber?: true | undefined;
}

export interface SealedForm {
  readonly id: string;
  readonly moduleId: string;
  readonly fieldSet: string;
  readonly mode: 'create' | 'edit';
  readonly sections: AdminFormDeclaration['sections'];
}

export interface SealedFieldSet {
  readonly id: string;
  readonly ownerModuleId: string;
  readonly set: FieldSetDeclaration;
  readonly forms: readonly SealedForm[];
  /** In (module id, target) order. */
  readonly overrides: readonly SealedOverride[];
  /** Field key → contributions, in module-id order. Family members are their own keys. */
  readonly rules: ReadonlyMap<string, readonly RuleContribution[]>;
  /** Field key → the owner's own `writePermission`. */
  readonly ownerWritePermissions: ReadonlyMap<string, string>;
  /**
   * The non-owner modules admitted to contribute `fieldBehaviours` to this set
   * (R-13, `field-rules.md` §4): every `deployment` module and every package
   * the deployment grants the set, in code-point order, before presence.
   */
  readonly behaviourModules: readonly string[];
  /** Resolve a key — live, alias or family member — to its declaration. */
  field(key: string): FieldDeclaration | undefined;
}

export interface SealedWriter {
  readonly set: SealedFieldSet;
  readonly writer: FieldSetWriter;
}

/**
 * One slot projection on one action of its `on` (issue #2080, D-300.73): what
 * the projection step and the agreement check run.
 */
export interface SealedProjection {
  readonly moduleId: string;
  readonly hookId: string;
  readonly fieldSet: string;
  readonly mismatchCode: string;
  readonly schema: SlotProjectionSchema;
  readonly entries: readonly SlotProjectionEntry[];
  /** The action's writer of the field set; `undefined` when the action writes none of it. */
  readonly writer: FieldSetWriter | undefined;
}

export interface SealedForms {
  readonly fieldSets: ReadonlyMap<string, SealedFieldSet>;
  /** Every form, in (field set, declaration) order. */
  readonly forms: readonly SealedForm[];
  readonly writersByAction: ReadonlyMap<string, readonly SealedWriter[]>;
  /**
   * Field set id → its slot keys' write permissions, in (module id, key)
   * order (issue #2099, D-300.91). A field set no slot hook guards has no entry.
   */
  readonly slotWritePermissions: ReadonlyMap<string, readonly SealedSlotWritePermission[]>;
  /** Action → its slot projections, in (module id, hook id) order (issue #2080). */
  readonly projectionsByAction: ReadonlyMap<string, readonly SealedProjection[]>;
  /** Control id → its declaring module (`null` for a platform control) and declaration. */
  readonly controls: ReadonlyMap<string, { readonly moduleId: string | null; readonly control: InputControlDeclaration }>;
  /** Module format id → its registering module and validator. */
  readonly formats: ReadonlyMap<string, { readonly moduleId: string; readonly validate: (value: string) => boolean }>;
  readonly warnings: readonly FormCompositionWarning[];
  /**
   * Every composed module, present or not: the modules whose slot keys an
   * operator row may name (`operator-form-layout.md` §2, D-300.17).
   */
  readonly modules: ReadonlySet<string>;
  /**
   * Every validated erasure action (D-300.54) — a field set's `erasures` and
   * a manifest's `erasureActions` (`specs/189-command-middleware/` D-296.13) —
   * in code-point order. The
   * command-middleware seal reads it, so a catch-all or prefix `admit` never
   * refuses one (`specs/189-command-middleware/` D-296.11).
   */
  readonly erasureActions: ReadonlySet<string>;
  /**
   * The same erasures with the module that declared each, in code-point order
   * of the action: what the erasure-grant seal mints from
   * (`specs/189-command-middleware/` D-296.12, D-296.13).
   */
  readonly erasures: readonly { readonly action: string; readonly moduleId: string }[];
}

const byModule = <T extends { readonly moduleId: string }>(a: T, b: T): number => byCodePoint(a.moduleId, b.moduleId);

interface ResolvedKey {
  readonly field: FieldDeclaration;
  /** The key the rest of the platform uses: the live key, or the family member. */
  readonly key: string;
  readonly alias: boolean;
}

function keyResolver(set: FieldSetDeclaration): (key: string) => ResolvedKey | undefined {
  const live = new Map<string, FieldDeclaration>();
  const aliases = new Map<string, FieldDeclaration>();
  const families = new Map<string, FieldDeclaration>();
  for (const field of set.fields) {
    live.set(field.key, field);
    if (field.key.endsWith('.*')) families.set(field.key.slice(0, -2), field);
    for (const alias of field.deprecatedAliases ?? []) aliases.set(alias.key, field);
  }
  return (key) => {
    const field = live.get(key);
    if (field !== undefined) return { field, key, alias: false };
    const aliased = aliases.get(key);
    if (aliased !== undefined) return { field: aliased, key: aliased.key, alias: true };
    const dot = key.indexOf('.');
    if (dot > 0 && !key.endsWith('.*')) {
      const family = families.get(key.slice(0, dot));
      if (family !== undefined) return { field: family, key, alias: false };
    }
    return undefined;
  };
}

/** Every key a form shows, in section order. */
function formKeys(form: SealedForm): string[] {
  return form.sections.flatMap((section) => [...section.keys]);
}

function sectionOf(form: SealedForm, key: string): string | undefined {
  return form.sections.find((section) => section.keys.includes(key))?.key;
}

/** A value the field's type can hold (a `default`). */
function holdsType(field: FieldDeclaration, value: unknown): boolean {
  const scalar = (type: FieldValueType, element: unknown): boolean => {
    switch (type) {
      case 'string':
      case 'reference':
        return typeof element === 'string';
      case 'integer':
        return typeof element === 'number' && Number.isInteger(element);
      case 'decimal':
        return (typeof element === 'number' && Number.isFinite(element)) || (typeof element === 'string' && /^-?\d+(\.\d+)?$/u.test(element));
      case 'boolean':
        return typeof element === 'boolean';
      case 'date':
        return typeof element === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(element);
      case 'datetime':
        return typeof element === 'string' && !Number.isNaN(Date.parse(element));
      case 'enum':
        return typeof element === 'string' && (field.options ?? []).includes(element);
      default:
        return false;
    }
  };
  if (field.type === 'composite') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (field.type.endsWith('[]')) {
    const element = field.type.slice(0, -2) as FieldValueType;
    return Array.isArray(value) && value.every((member) => scalar(element, member));
  }
  return scalar(field.type, value);
}

function conditionFields(condition: FieldCondition): string[] {
  if ('all' in condition) return condition.all.flatMap(conditionFields);
  if ('any' in condition) return condition.any.flatMap(conditionFields);
  if ('not' in condition) return conditionFields(condition.not);
  return [condition.field];
}

const STRINGISH: ReadonlySet<FieldValueType> = new Set(['string', 'string[]']);
const NUMERIC: ReadonlySet<FieldValueType> = new Set(['integer', 'decimal']);

/** Why a tightening is not a narrowing of `field`'s core rules, or `null`. */
function looseningOf(field: FieldDeclaration, validation: FieldValidationTightening): string | null {
  const bounds = field.bounds ?? {};
  if (validation.required === true && field.required) return `'required' on a field core already requires`;
  if ((validation.minLength !== undefined || validation.maxLength !== undefined) && !STRINGISH.has(field.type)) {
    return `a length bound on a ${field.type} field`;
  }
  if ((validation.min !== undefined || validation.max !== undefined) && !NUMERIC.has(field.type)) {
    return `a numeric bound on a ${field.type} field`;
  }
  if ((validation.pattern !== undefined || validation.format !== undefined) && !STRINGISH.has(field.type)) {
    return `a pattern or format on a ${field.type} field`;
  }
  if (validation.minLength !== undefined && bounds.minLength !== undefined && validation.minLength < bounds.minLength) {
    return `minLength ${validation.minLength} is below core's ${bounds.minLength}`;
  }
  if (validation.maxLength !== undefined && bounds.maxLength !== undefined && validation.maxLength > bounds.maxLength) {
    return `maxLength ${validation.maxLength} is above core's ${bounds.maxLength}`;
  }
  if (validation.min !== undefined && bounds.min !== undefined && validation.min < bounds.min) return `min ${validation.min} is below core's ${bounds.min}`;
  if (validation.max !== undefined && bounds.max !== undefined && validation.max > bounds.max) return `max ${validation.max} is above core's ${bounds.max}`;
  if (validation.options !== undefined) {
    if (field.type === 'enum' || field.type === 'enum[]') {
      const outside = validation.options.filter((option) => !(field.options ?? []).includes(option));
      if (outside.length > 0) return `options ${outside.join(', ')} are not in core's enum`;
    } else if (!STRINGISH.has(field.type)) {
      return `options on a ${field.type} field`;
    }
  }
  return null;
}

/** The fit table (`input-controls.md` §2): whether a control may replace `field`'s. */
function controlFits(field: FieldDeclaration, control: InputControlDeclaration, override: FieldOverride): boolean {
  switch (field.type) {
    case 'string':
      return control.outputType === 'string' || (control.outputType === 'enum' && control.optionsFromField === true && override.validation?.options !== undefined);
    case 'decimal':
      return control.outputType === 'decimal' || control.outputType === 'integer';
    case 'reference':
    case 'reference[]':
    case 'composite':
      return false;
    default:
      return control.outputType === field.type;
  }
}

const NON_CONFLICTING: ReadonlySet<FieldOverrideKind> = new Set(['hidden', 'readOnly']);
const SERVER_KINDS: ReadonlySet<FieldOverrideKind> = new Set(SERVER_ENFORCED_OVERRIDES);

/** The namespace of an action: the segment before its first dot. */
function namespaceOf(action: string): string {
  return action.slice(0, action.indexOf('.'));
}

/** Who owns an action, and how that was decided (`field-rules.md` §2, issue #2030). */
interface ActionOwner {
  readonly via: 'hookable' | 'listed' | 'namespace';
  /** `null` only for a namespace no composed module declares a hookable action in. */
  readonly moduleId: string | null;
}

const byModuleThenAction = (a: { moduleId: string; action: string }, b: { moduleId: string; action: string }): number =>
  byCodePoint(a.moduleId, b.moduleId) || byCodePoint(a.action, b.action);

/**
 * The owner of every action a writer may name (`field-rules.md` §2, issue
 * #2030, owner ruling on #2086), refusing the declarations that would make it
 * ambiguous. A hookable action is its declaring module's; a rule-check-only
 * action is the module's whose manifest lists it in `ruleCheckActions`; any
 * other action is the module's that declares hookable actions in its
 * namespace. Two modules in one namespace, one action listed twice, and a
 * listed action that is hookable are refused, so every answer is one module.
 */
function actionOwnership(
  hookableActions: FormDeclarationsInput['hookableActions'],
  ruleCheckActions: NonNullable<FormDeclarationsInput['ruleCheckActions']>,
): (action: string) => ActionOwner {
  const hookable = new Map(hookableActions.map((declaration) => [declaration.action, declaration.moduleId]));
  const namespaces = new Map<string, string>();
  for (const { moduleId, action } of [...hookableActions].sort(byModuleThenAction)) {
    const namespace = namespaceOf(action);
    const other = namespaces.get(namespace);
    if (other !== undefined && other !== moduleId) {
      throw new FormCompositionError(
        'shared-action-namespace',
        { moduleId },
        `'${other}' and '${moduleId}' both declare hookable actions in namespace '${namespace}' ('${action}')`,
        'A namespace is one module’s: name the module’s actions in a namespace of its own, never in another module’s (field-rules.md §2).',
      );
    }
    namespaces.set(namespace, moduleId);
  }
  const listed = new Map<string, string>();
  for (const { moduleId, action } of [...ruleCheckActions].sort(byModuleThenAction)) {
    const other = listed.get(action);
    if (other !== undefined && other !== moduleId) {
      throw new FormCompositionError(
        'duplicate-rule-check-action',
        { moduleId },
        `'${other}' and '${moduleId}' both list '${action}' in ruleCheckActions`,
        'An action is the module’s that runs it: only that module lists it in ruleCheckActions.',
      );
    }
    const declarer = hookable.get(action);
    if (declarer !== undefined) {
      throw new FormCompositionError(
        'rule-check-action-hookable',
        { moduleId },
        `ruleCheckActions lists '${action}', which '${declarer}' declares hookable`,
        'A rule-check-only action is never hookable (FR-113): drop it from ruleCheckActions, or run the write under an action of its own.',
      );
    }
    listed.set(action, moduleId);
  }
  return (action) => {
    const declarer = hookable.get(action);
    if (declarer !== undefined) return { via: 'hookable', moduleId: declarer };
    const lister = listed.get(action);
    if (lister !== undefined) return { via: 'listed', moduleId: lister };
    return { via: 'namespace', moduleId: namespaces.get(namespaceOf(action)) ?? null };
  };
}

/**
 * A writer's action is the field set owner's, or a dependency's (issue #2030):
 * otherwise the owner would attach its field-rule check to a write of a module
 * it does not know.
 */
function assertWriterOwnedByDependency(
  ownerModuleId: string,
  fieldSet: string,
  action: string,
  owner: ActionOwner,
  dependsOn: (moduleId: string, on: string) => boolean,
): void {
  if (owner.moduleId !== null && dependsOn(ownerModuleId, owner.moduleId)) return;
  const whose =
    owner.via === 'hookable'
      ? `a hookable action of '${owner.moduleId}'`
      : owner.via === 'listed'
        ? `a rule-check action '${owner.moduleId}' lists in ruleCheckActions`
        : owner.moduleId === null
          ? `listed in no ruleCheckActions, in namespace '${namespaceOf(action)}', where no composed module declares a hookable action`
          : `listed in no ruleCheckActions, in namespace '${namespaceOf(action)}' of '${owner.moduleId}'`;
  throw new FormCompositionError(
    'writer-owner-not-a-dependency',
    { moduleId: ownerModuleId, fieldSet },
    `writer '${action}' is ${whose}, and '${ownerModuleId}', the field set’s owner, does not depend on that module`,
    `List only actions of '${ownerModuleId}' or of a module it depends on (field-rules.md §2), and list a rule-check-only action in its module’s ruleCheckActions. Another module writes the field set through the owner’s port, or adds its own fields with fieldSlotHook.`,
  );
}

/**
 * The slot keys' write permissions, per field set (issue #2099, D-300.91,
 * `field-slots.md` §4): each `fieldSlotHook`'s `writePermissions`, mapped
 * through the actions it is on to the field sets those writers write. A hook
 * on an action that writes no field set guards no form field and is not
 * served. Refuses a code the module may not name, one key given two codes, and
 * a key guarded on some of the set's hooked actions — the actions the module's
 * `fieldSlotHook`s cover for that set, a hook without `writePermissions`
 * included — and not on others: a form is served one code per key, so the
 * kit would lock the field while the unguarded writer accepts it.
 */
function sealSlotWritePermissions(
  input: FormSealInput,
  writersByAction: ReadonlyMap<string, readonly SealedWriter[]>,
  dependsOn: (moduleId: string, on: string) => boolean,
): Map<string, SealedSlotWritePermission[]> {
  const declaredBy = input.permissionsByModule ?? {};
  const mayName = (moduleId: string, code: string): boolean =>
    Object.entries(declaredBy).some(([declarer, codes]) => codes.includes(code) && dependsOn(moduleId, declarer));
  // Field set → module → key → code; nested, so no composite key is needed.
  const bySet = new Map<string, Map<string, Map<string, string>>>();
  // Field set → module → the hooked actions, and key → the actions guarding it.
  const hookedActions = new Map<string, Map<string, Set<string>>>();
  const guardedOn = new Map<string, Map<string, Map<string, Set<string>>>>();
  const registrations = [...(input.slotWritePermissions ?? [])].sort(byModule);
  for (const { moduleId, actions, writePermissions } of registrations) {
    for (const action of actions) {
      for (const writer of writersByAction.get(action) ?? []) {
        const modules = hookedActions.get(writer.set.id) ?? new Map<string, Set<string>>();
        modules.set(moduleId, (modules.get(moduleId) ?? new Set<string>()).add(action));
        hookedActions.set(writer.set.id, modules);
        const guardModules = guardedOn.get(writer.set.id) ?? new Map<string, Map<string, Set<string>>>();
        const guardKeys = guardModules.get(moduleId) ?? new Map<string, Set<string>>();
        for (const key of Object.keys(writePermissions)) guardKeys.set(key, (guardKeys.get(key) ?? new Set<string>()).add(action));
        guardModules.set(moduleId, guardKeys);
        guardedOn.set(writer.set.id, guardModules);
      }
    }
    const setIds = [...new Set([...actions].sort(byCodePoint).flatMap((action) => (writersByAction.get(action) ?? []).map((writer) => writer.set.id)))].sort(byCodePoint);
    for (const setId of setIds) {
      for (const [key, code] of Object.entries(writePermissions).sort(([a], [b]) => byCodePoint(a, b))) {
        const subject = { moduleId, fieldSet: setId, field: `${moduleId}.${key}` };
        if (!mayName(moduleId, code)) {
          throw new FormCompositionError(
            'undeclared-slot-write-permission',
            subject,
            `fieldSlotHook writePermissions names '${code}', which neither '${moduleId}' nor a module it depends on declares`,
            'Declare the permission in this module’s manifest (permissions), or depend on the module that declares it.',
          );
        }
        const keys = bySet.get(setId) ?? new Map<string, Map<string, string>>();
        const codes = keys.get(moduleId) ?? new Map<string, string>();
        const existing = codes.get(key);
        if (existing !== undefined && existing !== code) {
          throw new FormCompositionError(
            'slot-write-permission-conflict',
            subject,
            `two fieldSlotHook registrations give the key different writePermissions: '${existing}' and '${code}'`,
            'A slot key has one write permission: name the same code in every fieldSlotHook of the module that writes it.',
          );
        }
        codes.set(key, code);
        keys.set(moduleId, codes);
        bySet.set(setId, keys);
      }
    }
  }
  for (const [setId, modules] of [...guardedOn].sort(([a], [b]) => byCodePoint(a, b))) {
    for (const [moduleId, keys] of [...modules].sort(([a], [b]) => byCodePoint(a, b))) {
      const hooked = hookedActions.get(setId)?.get(moduleId) ?? new Set<string>();
      for (const [key, guarded] of [...keys].sort(([a], [b]) => byCodePoint(a, b))) {
        const unguarded = [...hooked].filter((action) => !guarded.has(action)).sort(byCodePoint);
        if (unguarded.length === 0) continue;
        throw new FormCompositionError(
          'partial-slot-write-permission',
          { moduleId, fieldSet: setId, field: `${moduleId}.${key}` },
          `fieldSlotHook writePermissions guards the key on ${[...guarded].sort(byCodePoint).map((action) => `'${action}'`).join(', ')} and not on ${unguarded.map((action) => `'${action}'`).join(', ')}, which the module’s fieldSlotHooks also cover for this field set`,
          'A form is served one write permission per slot key: give every fieldSlotHook of the module that covers this field set the same writePermissions code for the key, or none.',
        );
      }
    }
  }
  const sealed = new Map<string, SealedSlotWritePermission[]>();
  for (const [setId, keys] of [...bySet].sort(([a], [b]) => byCodePoint(a, b))) {
    const entries: SealedSlotWritePermission[] = [];
    for (const [moduleId, codes] of [...keys].sort(([a], [b]) => byCodePoint(a, b))) {
      for (const [key, writePermission] of [...codes].sort(([a], [b]) => byCodePoint(a, b))) entries.push({ moduleId, key, writePermission });
    }
    sealed.set(setId, entries);
  }
  return sealed;
}

export function sealForms(input: FormSealInput): SealedForms {
  const warnings: FormCompositionWarning[] = [];
  const dependsOn = (moduleId: string, owner: string): boolean =>
    moduleId === owner || (input.moduleDependencies[moduleId] ?? []).includes(owner);
  const permissions = new Set(input.permissionCodes);
  const originOf = (moduleId: string): ModuleOrigin => input.origins[moduleId] ?? 'core';

  // ---- Field sets and forms -------------------------------------------------
  const sets = new Map<string, { moduleId: string; set: FieldSetDeclaration; resolve: (key: string) => ResolvedKey | undefined }>();
  for (const { moduleId, set } of [...input.fieldSets].sort((a, b) => byCodePoint(a.set.id, b.set.id) || byModule(a, b))) {
    const existing = sets.get(set.id);
    if (existing !== undefined) {
      throw new FormCompositionError(
        'duplicate-field-set',
        { moduleId, fieldSet: set.id },
        `field set '${set.id}' is declared by '${existing.moduleId}' and by '${moduleId}'`,
        'A field set is one host entity’s and has one owner; another module declares a form over it (adminForms) or a slot field.',
      );
    }
    sets.set(set.id, { moduleId, set, resolve: keyResolver(set) });
  }

  const formsById = new Map<string, SealedForm>();
  // Sorted, so the forms — and the effective-forms response and its ETag —
  // never follow the order the manifests arrived in.
  for (const { moduleId, form } of [...input.adminForms].sort((a, b) => byCodePoint(a.form.id, b.form.id))) {
    const existing = formsById.get(form.id);
    if (existing !== undefined) {
      throw new FormCompositionError(
        'duplicate-form',
        { moduleId, fieldSet: form.fieldSet },
        `form '${form.id}' is declared by '${existing.moduleId}' and by '${moduleId}'`,
        'A form id is frozen identity and has one declaring module; give the second form its own id.',
      );
    }
    const owner = sets.get(form.fieldSet);
    if (owner === undefined) {
      throw new FormCompositionError(
        'unknown-field-set',
        { moduleId, fieldSet: form.fieldSet },
        `form '${form.id}' lays out field set '${form.fieldSet}', which no composed module declares`,
        'Declare the field set in its owner’s manifest (fieldSets), or depend on the module that does.',
      );
    }
    if (!dependsOn(moduleId, owner.moduleId)) {
      throw new FormCompositionError(
        'form-owner-not-a-dependency',
        { moduleId, fieldSet: form.fieldSet },
        `form '${form.id}' is declared by a module that does not depend on '${owner.moduleId}', the field set’s owner`,
        `Add '${owner.moduleId}' to the manifest’s dependencies (FR-083).`,
      );
    }
    for (const key of form.sections.flatMap((section) => section.keys)) {
      const resolved = owner.resolve(key);
      if (resolved === undefined || resolved.alias) {
        throw new FormCompositionError(
          'unknown-field',
          { moduleId, fieldSet: form.fieldSet, field: key },
          `form '${form.id}' shows '${key}', which is not a live key of the field set`,
          'Show a declared key of the field set; a renamed key is shown under its new name.',
        );
      }
    }
    formsById.set(form.id, { id: form.id, moduleId, fieldSet: form.fieldSet, mode: form.mode, sections: form.sections });
  }
  const formsOf = (setId: string): SealedForm[] => [...formsById.values()].filter((form) => form.fieldSet === setId);

  // ---- Controls and formats -------------------------------------------------
  const controls = new Map<string, { moduleId: string | null; control: InputControlDeclaration }>();
  for (const control of PLATFORM_INPUT_CONTROLS) controls.set(control.id, { moduleId: null, control });
  for (const { moduleId, control } of input.inputControls) controls.set(control.id, { moduleId, control });

  const formats = new Map<string, { moduleId: string; validate: (value: string) => boolean }>();
  for (const format of input.formats) {
    if (!format.id.startsWith(`${format.moduleId}.`)) {
      throw new FormCompositionError(
        'foreign-field-format',
        { moduleId: format.moduleId },
        `ctx.fieldFormats registers '${format.id}' outside the module’s namespace`,
        `Name the format '${format.moduleId}.<name>'; the platform formats are the platform’s.`,
      );
    }
    if (formats.has(format.id)) {
      throw new FormCompositionError(
        'duplicate-field-format',
        { moduleId: format.moduleId },
        `format '${format.id}' is registered twice`,
        'Register each format once, from the module’s registerModule.',
      );
    }
    formats.set(format.id, { moduleId: format.moduleId, validate: format.validate });
  }
  // The check's own format validators, for the system-value refusal below.
  const systemValueFormats = formatValidator(formats);
  const formatOwner = (format: string): string | null | undefined =>
    isPlatformFormat(format) ? null : formats.get(format)?.moduleId;

  // ---- Writers (owner side, field-rules.md §2) --------------------------------
  const declarations = new Map(input.hookableActions.map((declaration) => [declaration.action, declaration]));
  const actionOwner = actionOwnership(input.hookableActions, input.ruleCheckActions ?? []);
  const registered = new Map<string, readonly FieldSetWriter[]>();
  const erasureActions: string[] = [];
  const erasureOwners = new Map<string, string>();
  for (const { moduleId, set, writers, erasures, familyMembers } of input.writers) {
    const declared = sets.get(set.id);
    if (declared === undefined) {
      throw new FormCompositionError(
        'unknown-field-set',
        { moduleId, fieldSet: set.id },
        `ctx.fieldSets registers writers for '${set.id}', which no manifest declares`,
        'Declare the field set in this module’s manifest (fieldSets) and register that constant.',
      );
    }
    if (declared.moduleId !== moduleId) {
      throw new FormCompositionError(
        'foreign-field-set-registration',
        { moduleId, fieldSet: set.id },
        `ctx.fieldSets registers writers for a field set owned by '${declared.moduleId}'`,
        'Only the owner lists the writers of its entity; a slot module writes through fieldSlotHook on those writers.',
      );
    }
    if (registered.has(set.id)) {
      throw new FormCompositionError(
        'duplicate-field-set-registration',
        { moduleId, fieldSet: set.id },
        'the field set is registered with ctx.fieldSets twice',
        'Register each field set once, with every writer in one entry.',
      );
    }
    for (const writer of writers) {
      const action = writer.on.action;
      const declaration = declarations.get(action);
      if (writer.ruleCheckOnly === true) {
        if (declaration !== undefined) {
          throw new FormCompositionError(
            'rule-check-only-writer-hookable',
            { moduleId, fieldSet: set.id },
            `writer '${action}' is rule-check-only, and '${declaration.moduleId}' declares it hookable`,
            'A write a stored-revert undo reverses runs under an action of its own that is never hookable (FR-113): rename the action, or drop ruleCheckOnly.',
          );
        }
        if (writer.derivedInput === true) {
          throw new FormCompositionError(
            'derived-input-rule-check-only',
            { moduleId, fieldSet: set.id },
            `writer '${action}' is rule-check-only and registers derivedInput`,
            'A rule-check-only writer carries no extensions, so no slot projection reaches it (issue #2080): drop derivedInput.',
          );
        }
      } else if (declaration === undefined || !declaration.phases.includes('beforeCommit')) {
        throw new FormCompositionError(
          'writer-not-hookable',
          { moduleId, fieldSet: set.id },
          `writer '${action}' is not a hookable action offering beforeCommit`,
          'Declare the action in the manifest’s hookableActions with beforeCommit, or — for a write an undo reverses — register it with ruleCheckOnly: true (FR-081, FR-113).',
        );
      }
      assertWriterOwnedByDependency(moduleId, set.id, action, actionOwner(action), dependsOn);
      for (const key of writer.writes) {
        const resolved = declared.resolve(key);
        if (resolved === undefined || resolved.alias) {
          throw new FormCompositionError(
            'unknown-field',
            { moduleId, fieldSet: set.id, field: key },
            `writer '${action}' lists '${key}' in writes, which is not a key of the field set`,
            'List the live keys the writer changes and projects.',
          );
        }
      }
    }
    // D-300.54 (constitution 4.7.0 XV): an erasure is admitted beside a
    // server-enforced kind because it is never a writer, so no narrowed rule
    // reaches it. Registered as a writer too, a deployment's rule would refuse
    // it. It stays out of `registered`, so `accepts-unenforceable` does not
    // count it.
    //
    // Issue #2105: the declaration is held to what it claims. The action is the
    // owner's, decided by the one resolver the writers use (hookable
    // declaration, then `ruleCheckActions`, then the namespace) — an erasure is
    // never listed in `ruleCheckActions`, so the namespace normally decides.
    // The objectType is the record the set's writers write, read strictly: it
    // must be every writer's, so a set whose writers disagree, or that has
    // none, admits no erasure. A typo in the verb of an action in the owner's
    // namespace resolves to the owner and is not caught here; the owner's
    // derived writer test (D-300.49) holds every erasure to a Command its
    // sources run.
    const writerActions = new Set(writers.map((writer) => writer.on.action));
    const writerObjectTypes = [...new Set(writers.map((writer) => writer.on.objectType))].sort(byCodePoint);
    for (const erasure of erasures ?? []) {
      const owner = actionOwner(erasure.action);
      if (owner.moduleId !== moduleId) {
        const whose =
          owner.moduleId === null
            ? `its namespace '${namespaceOf(erasure.action)}' is no composed module's`
            : owner.via === 'hookable'
              ? `it is a hookable action of '${owner.moduleId}'`
              : owner.via === 'listed'
                ? `'${owner.moduleId}' lists it in ruleCheckActions`
                : `it is in namespace '${namespaceOf(erasure.action)}' of '${owner.moduleId}'`;
        throw new FormCompositionError(
          'erasure-owner-mismatch',
          { moduleId, fieldSet: set.id },
          `erasure '${erasure.action}' is not an action of '${moduleId}', the field set’s owner: ${whose}`,
          `Declare as an erasure only a Command '${moduleId}' runs on its own entity, named in its own namespace; check the action for a typo (constitution XV, field-rules.md §2).`,
        );
      }
      if (writerObjectTypes.length !== 1 || writerObjectTypes[0] !== erasure.objectType) {
        const written =
          writerObjectTypes.length === 0
            ? 'the set has no writer, so no record to match'
            : writerObjectTypes.length === 1
              ? `its writers write '${writerObjectTypes[0]}'`
              : `its writers disagree (${writerObjectTypes.map((type) => `'${type}'`).join(', ')})`;
        throw new FormCompositionError(
          'erasure-object-type-mismatch',
          { moduleId, fieldSet: set.id },
          `erasure '${erasure.action}' of '${moduleId}' declares objectType '${erasure.objectType}', and ${written}`,
          'Give the erasure the objectType of the record its Command audits, the one every writer of the set writes (field-rules.md §2).',
        );
      }
      if (writerActions.has(erasure.action)) {
        throw new FormCompositionError(
          'erasure-is-writer',
          { moduleId, fieldSet: set.id },
          `'${erasure.action}' is declared an erasure and registered as a writer of the set`,
          'An erasure is never held to a narrowed rule (constitution XV): list it in erasures only, or drop it from erasures if it is not an erasure.',
        );
      }
      erasureActions.push(erasure.action);
      erasureOwners.set(erasure.action, moduleId);
    }
    // D-300.86: a member source names a family the set declares, never a plain key.
    for (const key of Object.keys(familyMembers ?? {}).sort(byCodePoint)) {
      if (!key.endsWith('.*') || !declared.set.fields.some((field) => field.key === key)) {
        throw new FormCompositionError(
          'unknown-field',
          { moduleId, fieldSet: set.id, field: key },
          `ctx.fieldSets registers a familyMembers source for '${key}', which is not a family the field set declares`,
          'Key familyMembers by a family key of the set (\'<prefix>.*\'); a plain key has one value, not members.',
        );
      }
    }
    registered.set(set.id, writers);
  }

  // `specs/189-command-middleware/` D-296.13 (R-24, issue #2189): the
  // erasures a manifest lists in `erasureActions`, which no field set
  // carries. A listed action is the listing module's whatever its namespace,
  // as in `ruleCheckActions`, so the one resolver decides only against
  // another module: its hookable action or hookable namespace refuses, and so
  // does a rule-check action of any module. There is no record to hold an
  // `objectType` to, so none is declared. Sorted, so the same composition
  // refuses with the same error whatever order the manifests came in.
  const allWriterActions = new Set(input.writers.flatMap(({ writers }) => writers.map((writer) => writer.on.action)));
  // A module that declares no hookable action (`forms`, `returns`) holds no
  // namespace in `actionOwner`, so without this an overlay could list an
  // erasure in its namespace and be minted that module's grant. An erasure,
  // listed or carried by a field set, claims its namespace for its module.
  // A core module's claim wins over a package's, and a package's over a
  // deployment overlay's (#2256), so the refusal below names the manifest that
  // trespassed, not the module whose namespace it is, whichever sorts first.
  const ORIGIN_RANK: Readonly<Record<ModuleOrigin, number>> = { core: 0, package: 1, deployment: 2 };
  const erasureNamespaces = new Map<string, string>();
  for (const { moduleId, action } of [
    ...[...erasureOwners].map(([action, moduleId]) => ({ moduleId, action })),
    ...(input.erasureActions ?? []),
  ].sort((a, b) => ORIGIN_RANK[originOf(a.moduleId)] - ORIGIN_RANK[originOf(b.moduleId)] || byModuleThenAction(a, b))) {
    if (!erasureNamespaces.has(namespaceOf(action))) erasureNamespaces.set(namespaceOf(action), moduleId);
  }
  const listedErasures = new Map<string, string>();
  for (const { moduleId, action } of [...(input.erasureActions ?? [])].sort(byModuleThenAction)) {
    const other = listedErasures.get(action);
    if (other !== undefined && other !== moduleId) {
      throw new FormCompositionError(
        'duplicate-erasure-action',
        { moduleId },
        `'${other}' and '${moduleId}' both list '${action}' in erasureActions`,
        'An erasure has one owner, the module that runs it: only that module lists it.',
      );
    }
    const owner = actionOwner(action);
    if (owner.via === 'listed') {
      throw new FormCompositionError(
        'erasure-is-writer',
        { moduleId },
        `erasureActions lists '${action}', which '${owner.moduleId}' lists in ruleCheckActions`,
        'An erasure is never held to a narrowed rule (constitution XV): drop it from one of the two lists, or run the erasure under an action of its own.',
      );
    }
    if (owner.moduleId !== null && owner.moduleId !== moduleId) {
      const whose =
        owner.via === 'hookable'
          ? `it is a hookable action of '${owner.moduleId}'`
          : `it is in namespace '${namespaceOf(action)}' of '${owner.moduleId}'`;
      throw new FormCompositionError(
        'erasure-owner-mismatch',
        { moduleId },
        `erasureActions lists '${action}', which is not an action of '${moduleId}': ${whose}`,
        `List as an erasure only a Command '${moduleId}' runs, outside another module's namespace; check the action for a typo (field-rules.md §2).`,
      );
    }
    const claimant = erasureNamespaces.get(namespaceOf(action));
    if (owner.moduleId === null && claimant !== undefined && claimant !== moduleId) {
      throw new FormCompositionError(
        'erasure-owner-mismatch',
        { moduleId },
        `erasureActions lists '${action}', which is not an action of '${moduleId}': '${claimant}' declares erasures in namespace '${namespaceOf(action)}'`,
        `List as an erasure only a Command '${moduleId}' runs, outside another module's namespace; check the action for a typo (field-rules.md §2).`,
      );
    }
    if (allWriterActions.has(action)) {
      throw new FormCompositionError(
        'erasure-is-writer',
        { moduleId },
        `erasureActions lists '${action}', which is registered as a writer of a field set`,
        'An erasure is never held to a narrowed rule (constitution XV): drop it from erasureActions, or from the writers if it is an erasure.',
      );
    }
    if (erasureOwners.has(action)) {
      throw new FormCompositionError(
        'erasure-declared-twice',
        { moduleId },
        `erasureActions lists '${action}', which a field set of '${erasureOwners.get(action)}' also declares an erasure`,
        'Declare an erasure once: in its field set’s erasures when a field set carries it, in the manifest’s erasureActions when none does.',
      );
    }
    listedErasures.set(action, moduleId);
  }
  for (const [action, moduleId] of listedErasures) {
    erasureActions.push(action);
    erasureOwners.set(action, moduleId);
  }

  const writesKey = (setId: string, key: string): boolean =>
    (registered.get(setId) ?? []).some((writer) =>
      writer.writes.some((written) => written === key || (key.endsWith('.*') && written.startsWith(key.slice(0, -1)))),
    );

  for (const { moduleId, set } of sets.values()) {
    for (const field of set.fields) {
      if (field.writePermission !== undefined && !permissions.has(field.writePermission)) {
        throw new FormCompositionError(
          'unknown-permission',
          { moduleId, fieldSet: set.id, field: field.key },
          `writePermission '${field.writePermission}' is not a permission any composed manifest declares`,
          'Declare the permission in the owner’s manifest (permissions), or name a declared one.',
        );
      }
      const enforced = field.accepts.some((kind) => SERVER_KINDS.has(kind)) || field.writePermission !== undefined;
      if (enforced && !writesKey(set.id, field.key)) {
        throw new FormCompositionError(
          'accepts-unenforceable',
          { moduleId, fieldSet: set.id, field: field.key },
          'the field accepts a server-enforced kind (validation, requiredWhen, writePermission), or declares a writePermission, and no registered writer writes it',
          'List the field in the writes of every writer that changes it, with a projection that returns it, or narrow accepts to presentation kinds.',
        );
      }
    }
  }

  // ---- Grants (field-overrides.md §4) -----------------------------------------
  const grants = input.formOverrideGrants ?? {};
  const grantedTo = new Map<string, Set<string>>();
  for (const [setId, entries] of Object.entries(grants).sort(([a], [b]) => byCodePoint(a, b))) {
    for (const grant of entries) {
      if (!sets.has(setId)) {
        throw new InvalidFormOverrideGrantError('unknown-field-set', grant.moduleId, setId, `no composed module declares field set '${setId}'`);
      }
      if (input.origins[grant.moduleId] === undefined) {
        throw new InvalidFormOverrideGrantError('unknown-module', grant.moduleId, setId, `'${grant.moduleId}' is not composed in this deployment`);
      }
      if (originOf(grant.moduleId) !== 'package') {
        throw new InvalidFormOverrideGrantError('not-a-package', grant.moduleId, setId, `'${grant.moduleId}' is of origin '${originOf(grant.moduleId)}'`);
      }
      const installed = input.installedPackageNames[grant.moduleId];
      if (installed !== grant.packageName) {
        throw new InvalidFormOverrideGrantError(
          'package-name-mismatch',
          grant.moduleId,
          setId,
          `the grant names '${grant.packageName}', and the installed package is '${installed ?? '(unknown)'}'`,
        );
      }
      // A grant no override uses is not refused here: a `fieldBehaviours`
      // entry may use it, and only the admin half reads those. `check:admin-forms`
      // and `endora generate` refuse an unused grant (`unused-grant`, owner
      // ruling of 2026-12-01, #2098).
      const granted = grantedTo.get(setId) ?? new Set<string>();
      granted.add(grant.moduleId);
      grantedTo.set(setId, granted);
    }
  }

  // ---- Overrides, one at a time (field-overrides.md §3) -----------------------
  const sealedOverrides = new Map<string, SealedOverride[]>();
  const sortedOverrides = [...input.formOverrides].sort((a, b) => byModule(a, b) || byCodePoint(a.override.target, b.override.target));
  for (const { moduleId, override } of sortedOverrides) {
    const dot = override.target.indexOf('.');
    const setId = override.target.slice(0, dot);
    const targetKey = override.target.slice(dot + 1);
    const declared = sets.get(setId);
    const subject = { moduleId, fieldSet: setId, field: targetKey };
    if (declared === undefined) {
      throw new FormCompositionError(
        'unknown-field-set',
        subject,
        `the override targets '${override.target}', and no composed module declares field set '${setId}'`,
        'Target a field set a composed module declares, and depend on its owner.',
      );
    }
    const owner = declared.moduleId;
    const origin = originOf(moduleId);
    if (moduleId !== owner) {
      if (origin === 'core') {
        throw new FormCompositionError(
          'foreign-override',
          subject,
          `a core module overrides a field of '${owner}'`,
          'Core is one product: change the owner’s declaration instead. Overrides are a deployment’s, or a granted package’s (D-300.2).',
        );
      }
      if (origin === 'package' && !(grantedTo.get(setId)?.has(moduleId) ?? false)) {
        throw new PackageFormOverrideNotGrantedError(moduleId, setId, targetKey);
      }
      if (!dependsOn(moduleId, owner)) {
        throw new FormCompositionError(
          'override-owner-not-a-dependency',
          subject,
          `the overriding module does not depend on '${owner}', the field set’s owner`,
          `Add '${owner}' to the manifest’s dependencies.`,
        );
      }
    }
    const resolved = declared.resolve(targetKey);
    if (resolved === undefined) {
      throw new FormCompositionError(
        'unknown-field',
        subject,
        `'${targetKey}' is not a key of field set '${setId}'`,
        'Target a declared key (a slot field is its module’s own, not a target).',
      );
    }
    if (resolved.alias) {
      warnings.push({
        code: 'deprecated-target',
        moduleId,
        fieldSet: setId,
        field: targetKey,
        message: `[forms] deprecated-target: the override of '${moduleId}' targets '${override.target}', a deprecated alias of '${resolved.key}'; it is refused one release after the rename (FR-071). Target '${setId}.${resolved.key}'.`,
      });
    }
    const field = resolved.field;
    const fieldKey = resolved.key;
    const at = { moduleId, fieldSet: setId, field: fieldKey };
    const kinds = fieldOverrideKinds(override);
    const member = field.key !== fieldKey && field.key.endsWith('.*');

    const notAccepted = kinds.filter((kind) => !field.accepts.includes(kind));
    if (notAccepted.length > 0) {
      throw new FormCompositionError(
        'override-not-accepted',
        at,
        `the override sets ${notAccepted.join(', ')}, which the field does not accept (it accepts ${field.accepts.join(', ') || 'nothing'})`,
        'Override only what the owner invites in accepts; ask the owner to widen accepts for anything else.',
      );
    }
    // D-300.89: a family's `validation` binds its members, one at a time. Their types are data,
    // and the field-rule check reads a value only at the key a rule names, where no write has
    // one for the family's own key: a family-wide bound would bind nothing, and a family-wide
    // `required` would refuse every create.
    if (fieldKey === field.key && field.key.endsWith('.*') && kinds.includes('validation')) {
      throw new FormCompositionError(
        'override-not-accepted',
        at,
        `the override sets validation on the family '${field.key}' itself, whose members' types are data`,
        `Target one member instead: '${setId}.${field.key.slice(0, -1)}<code>'.`,
      );
    }
    // D-300.92: a member's `validation` takes no `required`. Whether a member applies to a record
    // is data, and a create holds every rule in force (D-300.11): a member `required` would refuse
    // every create of a record the member does not apply to. The owner binds that presence itself.
    if (member && override.validation?.required === true) {
      throw new FormCompositionError(
        'override-not-accepted',
        at,
        `the override sets required on family member '${fieldKey}', whose applicability to a record is data`,
        'Drop required: make the member required where its owner keeps that, for an attribute its Required setting on the attribute set.',
      );
    }
    if (override.hidden === true && field.required) {
      throw new FormCompositionError(
        'hidden-required-field',
        at,
        'the override hides a field core requires',
        'A required field cannot be hidden; use the replacement pattern only on an optional field.',
      );
    }
    if (override.hidden === true && override.default !== undefined) {
      throw new FormCompositionError('default-on-hidden', at, 'the override sets a default on a field it hides', 'Drop the default, or show the field.');
    }
    if (override.default !== undefined && !holdsType(field, override.default)) {
      throw new FormCompositionError(
        'default-type-mismatch',
        at,
        `the default ${JSON.stringify(override.default)} is not a ${field.type} value${field.options ? ` of ${field.options.join(', ')}` : ''}`,
        'Give a default of the field’s type.',
      );
    }

    // Forms the presentation kinds apply to. A family member counts as shown
    // wherever the form shows its family (D-300.84): the form's keys are
    // compared with the declaration's key, never with the member key.
    const showing = formsOf(setId).filter((form) => formKeys(form).includes(field.key));
    let forms: string[];
    if (override.forms !== undefined) {
      forms = [];
      for (const formId of override.forms) {
        const form = formsById.get(formId);
        if (form === undefined || form.fieldSet !== setId) {
          throw new FormCompositionError('unknown-form', at, `forms names '${formId}', which is not a form of '${setId}'`, `Name a form of '${setId}': ${formsOf(setId).map((f) => f.id).join(', ') || '(none declared)'}.`);
        }
        forms.push(formId);
      }
    } else {
      forms = showing.map((form) => form.id);
    }

    if (override.position !== undefined && member) {
      // D-300.85: a member's position orders it among the members of its own
      // family, and does nothing else. Members are data, so existence is never
      // checked here.
      const position = override.position;
      if (position.section !== undefined) {
        throw new FormCompositionError(
          'unknown-section',
          at,
          `the position of family member '${fieldKey}' names section '${position.section}'`,
          `A member stays with its family: name another member of '${field.key}' as before or after, and no section.`,
        );
      }
      const anchor = position.before ?? position.after;
      const anchorResolved = anchor === undefined ? undefined : declared.resolve(anchor);
      if (anchor === undefined || anchorResolved === undefined || anchorResolved.field !== field || anchorResolved.key === field.key || anchor === fieldKey) {
        throw new FormCompositionError(
          'unknown-field',
          { moduleId, fieldSet: setId, field: anchor ?? fieldKey },
          `the position of family member '${fieldKey}' anchors on '${anchor ?? '(nothing)'}', which is not another member of '${field.key}'`,
          `Anchor a member on another member of the same family ('${field.key.slice(0, -1)}<code>'), never on a declared key, on itself or on another family's member.`,
        );
      }
    } else if (override.position !== undefined) {
      const position = override.position;
      for (const formId of forms) {
        const form = formsById.get(formId)!;
        const anchor = position.before ?? position.after;
        if (anchor !== undefined) {
          const anchorResolved = declared.resolve(anchor);
          if (anchorResolved === undefined || !formKeys(form).includes(anchorResolved.key)) {
            throw new FormCompositionError(
              'unknown-field',
              { moduleId, fieldSet: setId, field: anchor },
              `the position of '${fieldKey}' anchors on '${anchor}', which form '${formId}' does not show`,
              'Anchor on a key the form shows, or narrow the override with forms.',
            );
          }
          if (position.section !== undefined && sectionOf(form, anchorResolved.key) !== position.section) {
            throw new FormCompositionError(
              'unknown-section',
              at,
              `the position names section '${position.section}', and its anchor '${anchor}' is in section '${sectionOf(form, anchorResolved.key)}' of '${formId}'`,
              'Name the anchor’s own section, or leave the section out.',
            );
          }
        } else if (position.section !== undefined && !form.sections.some((section) => section.key === position.section)) {
          throw new FormCompositionError(
            'unknown-section',
            at,
            `the position names section '${position.section}', which form '${formId}' does not have`,
            `Name a section of '${formId}': ${form.sections.map((section) => section.key).join(', ')}.`,
          );
        }
      }
    }

    if (override.validation !== undefined) {
      const loosening = looseningOf(field, override.validation);
      if (loosening !== null) {
        throw new FormCompositionError('override-loosens-rule', at, `the tightening is not a narrowing of core: ${loosening}`, 'A deployment may only narrow what core accepts (FR-022).');
      }
      if (override.validation.format !== undefined && formatOwner(override.validation.format) === undefined) {
        throw new FormCompositionError(
          'format-without-validator',
          at,
          `validation.format '${override.validation.format}' is neither a platform format nor registered with ctx.fieldFormats`,
          `Register a validator for '${override.validation.format}' from its module’s backend (ctx.fieldFormats), or use a platform format.`,
        );
      }
    }

    let controlModuleId: string | null = null;
    if (override.control !== undefined) {
      const entry = controls.get(override.control);
      if (entry === undefined) {
        throw new FormCompositionError(
          'unknown-control',
          at,
          `control '${override.control}' is neither a platform control nor declared in any composed manifest’s inputControls`,
          'Declare the control in its module’s manifest (inputControls), or pick a platform control.',
        );
      }
      if (!controlFits(field, entry.control, override)) {
        throw new FormCompositionError(
          'control-type-mismatch',
          at,
          `control '${override.control}' outputs ${entry.control.outputType}${entry.control.optionsFromField ? ' (options from the field)' : ''}, which does not fit a ${field.type} field`,
          'Pick a control whose output type fits the field (input-controls.md §2); a select on a string field needs validation.options.',
        );
      }
      const format = entry.control.format;
      if (format !== undefined && override.validation?.format !== undefined && override.validation.format !== format) {
        throw new FormCompositionError(
          'control-format-conflict',
          at,
          `the override names validation.format '${override.validation.format}', and its control '${override.control}' enforces '${format}'`,
          'The server enforces the control\u2019s own format, so the UI and the API hold one rule (FR-033): drop validation.format, or pick a control of that format.',
        );
      }
      if (format !== undefined && !isPlatformFormat(format) && formats.get(format)?.moduleId !== entry.moduleId) {
        throw new FormCompositionError(
          'format-without-validator',
          at,
          `control '${override.control}' declares format '${format}', and its module '${entry.moduleId}' registers no validator for it`,
          `Register the validator from '${entry.moduleId}'’s backend: ctx.fieldFormats([{ id: '${format}', validate }]).`,
        );
      }
      controlModuleId = entry.moduleId;
    }

    for (const condition of [override.visibleWhen, override.requiredWhen]) {
      if (condition === undefined) continue;
      for (const name of conditionFields(condition)) {
        const resolvedName = declared.resolve(name);
        const ownSlot = name.startsWith(`${moduleId}.`) && resolvedName === undefined;
        if (resolvedName === undefined && !ownSlot) {
          throw new FormCompositionError(
            'condition-foreign-field',
            at,
            `a condition names '${name}', which is neither a key of '${setId}' nor a slot field of '${moduleId}'`,
            `Name a key of '${setId}', or '${moduleId}.<key>' for this module’s own slot field (field-rules.md §3).`,
          );
        }
      }
    }

    if (override.writePermission !== undefined && !permissions.has(override.writePermission)) {
      throw new FormCompositionError(
        'unknown-permission',
        at,
        `writePermission '${override.writePermission}' is not a permission any composed manifest declares`,
        'Declare the permission in this module’s manifest (permissions), or name a declared one.',
      );
    }

    const list = sealedOverrides.get(setId) ?? [];
    list.push({ moduleId, origin, override, fieldKey, field, forms, kinds, controlModuleId });
    sealedOverrides.set(setId, list);
  }

  // ---- Overrides against each other ------------------------------------------
  const fieldSets = new Map<string, SealedFieldSet>();
  for (const { moduleId: owner, set, resolve } of sets.values()) {
    const overrides = sealedOverrides.get(set.id) ?? [];
    const forms = formsOf(set.id);

    const presentation = new Map<string, string>();
    for (const sealed of overrides) {
      for (const kind of sealed.kinds) {
        if (SERVER_KINDS.has(kind) || NON_CONFLICTING.has(kind)) continue;
        for (const formId of sealed.forms) {
          const slot = `${sealed.fieldKey}\0${formId}\0${kind}`;
          const other = presentation.get(slot);
          if (other !== undefined && other !== sealed.moduleId) {
            throw new FormCompositionError(
              'override-conflict',
              { moduleId: sealed.moduleId, fieldSet: set.id, field: sealed.fieldKey },
              `'${other}' and '${sealed.moduleId}' both set ${kind} on form '${formId}'`,
              'One module sets one presentation kind of one field per form; narrow one override with forms, or drop one.',
            );
          }
          presentation.set(slot, sealed.moduleId);
        }
      }
    }

    const ownerWritePermissions = new Map<string, string>();
    for (const field of set.fields) if (field.writePermission !== undefined) ownerWritePermissions.set(field.key, field.writePermission);

    const rules = new Map<string, RuleContribution[]>();
    const validations = new Map<string, ValidationContribution[]>();
    const writePermissionOf = new Map<string, { moduleId: string; code: string }>();
    for (const sealed of overrides) {
      const { override } = sealed;
      if (override.writePermission !== undefined) {
        const existing = writePermissionOf.get(sealed.fieldKey);
        const ownerCode = ownerWritePermissions.get(sealed.field.key);
        const clash = existing !== undefined && existing.code !== override.writePermission ? existing.moduleId : ownerCode !== undefined && ownerCode !== override.writePermission ? owner : undefined;
        if (clash !== undefined) {
          throw new FormCompositionError(
            'override-conflict',
            { moduleId: sealed.moduleId, fieldSet: set.id, field: sealed.fieldKey },
            `'${clash}' already sets a different writePermission on the field`,
            'A field has one effective writePermission: name the same code, or leave it to the module that sets it.',
          );
        }
        writePermissionOf.set(sealed.fieldKey, { moduleId: sealed.moduleId, code: override.writePermission });
      }
      // Two contributions (input-controls.md §3): the format — the control's, or
      // a module format — lapses while the module that validates it is off;
      // everything else the override states binds while its declaring module
      // is present.
      const controlEntry = override.control === undefined ? undefined : controls.get(override.control);
      const { format: ownFormat, ...stated } = override.validation ?? {};
      const format = ownFormat ?? controlEntry?.control.format;
      const wholeNumber = controlEntry !== undefined && sealed.field.type === 'decimal' && controlEntry.control.outputType === 'integer';
      const statedRules = Object.keys(stated).some((key) => key !== 'messageKey') ? (stated as FieldValidationTightening) : undefined;
      const list = rules.get(sealed.fieldKey) ?? [];
      const merged = validations.get(sealed.fieldKey) ?? [];
      if (statedRules !== undefined || override.requiredWhen !== undefined || override.writePermission !== undefined) {
        list.push({
          moduleId: sealed.moduleId,
          requires: [sealed.moduleId],
          ...(statedRules === undefined ? {} : { validation: statedRules }),
          ...(override.requiredWhen === undefined ? {} : { requiredWhen: override.requiredWhen }),
          ...(override.writePermission === undefined ? {} : { writePermission: override.writePermission }),
        });
        if (statedRules !== undefined) merged.push({ moduleId: sealed.moduleId, validation: statedRules });
      }
      if (format !== undefined || wholeNumber) {
        const requires = new Set([sealed.moduleId]);
        if (sealed.controlModuleId !== null) requires.add(sealed.controlModuleId);
        const formatModule = format === undefined ? null : formatOwner(format);
        if (formatModule !== null && formatModule !== undefined) requires.add(formatModule);
        const formatRule: FieldValidationTightening | undefined =
          format === undefined ? undefined : { format, ...(stated.messageKey === undefined ? {} : { messageKey: stated.messageKey }) };
        list.push({
          moduleId: sealed.moduleId,
          requires: [...requires].sort(byCodePoint),
          ...(formatRule === undefined ? {} : { validation: formatRule }),
          ...(wholeNumber ? { wholeNumber: true as const } : {}),
        });
        merged.push({ moduleId: sealed.moduleId, ...(formatRule === undefined ? {} : { validation: formatRule }), ...(wholeNumber ? { wholeNumber: true as const } : {}) });
      }
      if (list.length > 0) rules.set(sealed.fieldKey, list);
      if (merged.length > 0) validations.set(sealed.fieldKey, merged);
    }

    // Several modules' `requiredWhen` on one field are served one per
    // contribution (`requiredWhenConditions`, D-300.94), each within the caps
    // on its own; the deprecated combined key is left out when it would not
    // fit, so contributions that only fit apart are not refused here.

    for (const [fieldKey, contributions] of validations) {
      const field = resolve(fieldKey)!.field;
      const merged: MergedValidation = mergeValidation(contributions);
      const contradiction = contradictionOf(field, merged);
      if (contradiction !== null) {
        throw new FormCompositionError(
          'override-contradiction',
          { moduleId: contributions.map((c) => c.moduleId).join(', '), fieldSet: set.id, field: fieldKey },
          `the tightenings of ${[...new Set(contributions.map((c) => c.moduleId))].join(' and ')} together admit no value: ${contradiction}`,
          'Make the modules’ rules compatible, or drop one.',
        );
      }
      // D-300.31 — a value the owner's system paths write (a personal
      // organisation's VAT status) must pass the merged rule, or every held
      // system write would fail at run time: refused here, at boot.
      for (const value of field.systemValues ?? []) {
        const broken = isEmptyFieldValue(value)
          ? merged.required === undefined
            ? []
            : [{ ...merged.required, code: 'required' as const }]
          : violationsOf(field.type, value, merged, systemValueFormats);
        if (broken.length > 0) {
          const by = [...new Set(broken.map((violation) => violation.moduleId))];
          throw new FormCompositionError(
            'rule-excludes-system-value',
            { moduleId: by.join(', '), fieldSet: set.id, field: fieldKey },
            `the tightening of ${by.join(' and ')} rejects ${JSON.stringify(value)} (${broken.map((violation) => violation.code).join(', ')}), a value '${set.ownerModuleId}' writes on a system path`,
            `Admit ${JSON.stringify(value)} in the rule: the owner writes it itself, and a rule against it would refuse every such write.`,
          );
        }
      }
    }

    // required-not-fillable (D-300.12): effectively required on a create form,
    // and hidden there — a hidden field is never submitted, so no derivation
    // can fill it. `readOnly` there is `check:admin-forms`' to judge, because
    // whether a `fieldBehaviours` derivation fills it is the admin layer's.
    for (const form of forms.filter((f) => f.mode === 'create')) {
      for (const key of formKeys(form)) {
        const field = resolve(key)!.field;
        const tightened = (validations.get(key) ?? []).some((contribution) => contribution.validation?.required === true);
        if (!field.required && !tightened) continue;
        const blocker = overrides.find((sealed) => sealed.fieldKey === key && sealed.forms.includes(form.id) && sealed.override.hidden === true);
        if (blocker !== undefined) {
          throw new FormCompositionError(
            'required-not-fillable',
            { moduleId: blocker.moduleId, fieldSet: set.id, field: key },
            `the field is required on create form '${form.id}', and the override hides it there, so it is never submitted`,
            'Narrow the hiding override to edit forms with forms, or drop the tightened requirement; a field a create form must carry is shown on it.',
          );
        }
      }
    }

    fieldSets.set(set.id, {
      id: set.id,
      ownerModuleId: owner,
      set,
      forms,
      overrides,
      rules,
      ownerWritePermissions,
      behaviourModules: Object.keys(input.origins)
        .filter((moduleId) => moduleId !== owner && (originOf(moduleId) === 'deployment' || (grantedTo.get(set.id)?.has(moduleId) ?? false)))
        .sort(byCodePoint),
      field: (key) => resolve(key)?.field,
    });
  }

  const writersByAction = new Map<string, SealedWriter[]>();
  for (const [setId, writers] of [...registered].sort(([a], [b]) => byCodePoint(a, b))) {
    const sealed = fieldSets.get(setId)!;
    for (const writer of writers) {
      const list = writersByAction.get(writer.on.action) ?? [];
      list.push({ set: sealed, writer });
      writersByAction.set(writer.on.action, list);
    }
  }

  const projectionsByAction = sealProjections(input, sets, registered);

  return {
    fieldSets,
    forms: [...fieldSets.values()].flatMap((set) => set.forms),
    writersByAction,
    slotWritePermissions: sealSlotWritePermissions(input, writersByAction, dependsOn),
    projectionsByAction,
    controls,
    formats,
    warnings,
    modules: new Set(Object.keys(input.origins)),
    erasureActions: new Set([...new Set(erasureActions)].sort(byCodePoint)),
    erasures: [...erasureOwners]
      .sort(([a], [b]) => byCodePoint(a, b))
      .map(([action, moduleId]) => Object.freeze({ action, moduleId })),
  };
}

/**
 * Owner ruling D-300.80 (issue #2080): every writer of a projected key outside
 * the hook's `on` — hookable or rule-check-only — is listed in `unprojected`
 * with a reason, and `unprojected` lists nothing else. Nothing is refused at
 * run time; the gap is declared, and the divergence report shows it.
 */
function unprojectedProblems(
  moduleId: string,
  hook: string,
  setId: string,
  projection: SlotProjectionRecord['projection'],
  writers: readonly FieldSetWriter[],
): void {
  const on = new Set(projection.on);
  const keys = projection.entries.map((entry) => entry.key);
  const listed = new Map<string, number>();
  for (const { action } of projection.unprojected ?? []) listed.set(action, (listed.get(action) ?? 0) + 1);
  for (const key of keys) {
    for (const writer of writers) {
      const action = writer.on.action;
      if (on.has(action) || listed.has(action) || !writer.writes.includes(key)) continue;
      throw new FormCompositionError(
        'projection-unlisted-writer',
        { moduleId, fieldSet: setId, field: key },
        `${hook} projects onto '${key}', which '${action}' writes outside its on, and unprojected does not list it`,
        `Add { action: '${action}', reason } to the projection's unprojected, saying why that write may leave '${key}' apart from the slot value, or add the action to on.`,
      );
    }
  }
  for (const [action, count] of [...listed].sort(([a], [b]) => byCodePoint(a, b))) {
    const writer = writers.find((candidate) => candidate.on.action === action);
    const written = writer === undefined ? [] : keys.filter((key) => writer.writes.includes(key));
    const problem =
      count > 1
        ? 'lists it twice'
        : on.has(action)
          ? 'names an action of its on, which the projection holds'
          : writer === undefined
            ? `names an action that is no writer of '${setId}'`
            : written.length === 0
              ? `names a writer that writes none of the projected keys (${keys.join(', ')})`
              : null;
    if (problem === null) continue;
    throw new FormCompositionError(
      'projection-unprojected-unknown',
      { moduleId, fieldSet: setId, field: keys[0] ?? '' },
      `${hook}: its unprojected ${problem}: '${action}'`,
      'List in unprojected, once each, exactly the writers of a projected key outside on.',
    );
  }
}

/** The keys of a slot schema's shape, when it is an object schema; `undefined` otherwise. */
function shapeKeys(schema: SlotProjectionSchema): readonly string[] | undefined {
  const shape = (schema as { readonly shape?: unknown }).shape;
  return typeof shape === 'object' && shape !== null ? Object.keys(shape) : undefined;
}

/**
 * The slot projections (`specs/193-admin-form-extensions/` issue #2080,
 * D-300.72 to D-300.76; `contracts/field-overrides.md` §3), judged against
 * the field sets, the writers and each module's error codes, and planned per
 * action of each hook's `on`. Presence-blind, as the override seal is: a
 * module that is off still owns its projection, and switching it on must not
 * turn a composition into a conflicting one.
 */
function sealProjections(
  input: FormSealInput,
  sets: ReadonlyMap<string, { readonly moduleId: string; readonly set: FieldSetDeclaration; readonly resolve: (key: string) => ResolvedKey | undefined }>,
  registered: ReadonlyMap<string, readonly FieldSetWriter[]>,
): Map<string, SealedProjection[]> {
  const codes = new Set((input.errorCodes ?? []).map(({ moduleId, code }) => `${moduleId}\0${code}`));
  const claimed = new Map<string, string>();
  const byAction = new Map<string, SealedProjection[]>();
  const records = [...(input.projections ?? [])].sort((a, b) => byCodePoint(a.moduleId, b.moduleId) || byCodePoint(a.hookId, b.hookId));
  for (const { moduleId, hookId, projection } of records) {
    const setId = projection.fieldSet.id;
    const hook = `fieldSlotHook '${hookId}'`;
    const declared = sets.get(setId);
    const slotKeys = shapeKeys(projection.schema);
    const writersOf = (action: string): FieldSetWriter | undefined => (registered.get(setId) ?? []).find((writer) => writer.on.action === action);
    for (const entry of projection.entries) {
      const subject = { moduleId, fieldSet: setId, field: entry.key };
      if (declared === undefined) {
        throw new FormCompositionError(
          'projection-unknown-field',
          subject,
          `${hook} projects onto field set '${setId}', which no composed module declares`,
          'Project onto a field set a composed module declares, and depend on its owner.',
        );
      }
      const resolved = declared.resolve(entry.key);
      if (resolved === undefined || resolved.alias || resolved.key !== entry.key || resolved.field.key.endsWith('.*')) {
        throw new FormCompositionError(
          'projection-unknown-field',
          subject,
          `${hook} projects onto '${entry.key}', which is not a live key of the field set`,
          'Project onto a live key the field set declares: never a deprecated alias, a family or a family member.',
        );
      }
      if (slotKeys !== undefined && !slotKeys.includes(entry.from)) {
        throw new FormCompositionError(
          'projection-unknown-slot-key',
          subject,
          `${hook} projects from '${entry.from}', which its slot schema does not declare (${slotKeys.join(', ') || 'no key'})`,
          'Name a key of the slot schema as from.',
        );
      }
      if (!codes.has(`${moduleId}\0${projection.mismatchCode}`)) {
        throw new FormCompositionError(
          'projection-code-undeclared',
          subject,
          `${hook} refuses a disagreeing value with '${projection.mismatchCode}', which the module’s manifest does not declare in errorCodes`,
          `Declare '${projection.mismatchCode}' in the manifest’s errorCodes and translate it under errors.${projection.mismatchCode}.`,
        );
      }
      const writing = projection.on.flatMap((action) => {
        const writer = writersOf(action);
        return writer !== undefined && writer.writes.includes(entry.key) ? [writer] : [];
      });
      if (writing.length === 0) {
        throw new FormCompositionError(
          'projection-never-written',
          subject,
          `${hook} projects onto '${entry.key}', and no action of its on (${projection.on.join(', ')}) is a writer of '${setId}' that writes it`,
          'Hook a writer of the field set that lists the key in writes, or drop the projection.',
        );
      }
      for (const writer of writing) {
        if (writer.scoped === true) {
          throw new FormCompositionError(
            'projection-scoped-writer',
            subject,
            `${hook} projects onto '${entry.key}' on '${writer.on.action}', a scoped writer`,
            'A projection writes the global value only (FR-127): leave the scoped writer out of on.',
          );
        }
        if (writer.derivedInput !== true) {
          throw new FormCompositionError(
            'projection-writer-not-derivable',
            subject,
            `${hook} projects onto '${entry.key}' on '${writer.on.action}', whose writer does not register derivedInput`,
            `Ask '${declared.moduleId}', the owner, to register derivedInput: true on the writer and implement fieldInput on its Command (hookable-writers.md §4 item 6).`,
          );
        }
      }
      const target = `${setId}.${entry.key}`;
      const label = `fieldSlotHook '${hookId}' of '${moduleId}'`;
      const other = claimed.get(target);
      if (other !== undefined) {
        throw new FormCompositionError(
          'projection-conflict',
          subject,
          `${hook} projects onto '${target}', and so does ${other}`,
          'One core field is the projection of one value: drop one projection, whichever module is switched on.',
        );
      }
      claimed.set(target, label);
    }
    unprojectedProblems(moduleId, hook, setId, projection, registered.get(setId) ?? []);
    for (const action of projection.on) {
      const list = byAction.get(action) ?? [];
      list.push({
        moduleId,
        hookId,
        fieldSet: setId,
        mismatchCode: projection.mismatchCode,
        schema: projection.schema,
        entries: projection.entries,
        writer: writersOf(action),
      });
      byAction.set(action, list);
    }
  }
  return byAction;
}
