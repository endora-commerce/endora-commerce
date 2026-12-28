import { createHash } from 'node:crypto';
import type {
  EffectiveFormsResponse,
  FormExtensionsResponse,
  FormLayoutDetail,
  FormLayoutFieldInput,
  FormLayoutListResponse,
  FormLayoutOverrideInvalidDetail,
  FormLayoutOverrideRow,
  FormLayoutOverrideSource,
} from '@endora-commerce/contracts';
import type { CommandActor } from '../../commands/command.js';
import type { FieldProjectionSource, FieldProjectionStep, FieldRuleCheck, FieldRuleCheckSource } from '../../commands/hooks/types.js';
import type { AdminPermissionChecker } from '../ports/require-admin.js';
import { computeEffectiveForms } from './effective-forms.js';
import type { FormCompositionWarning } from './errors.js';
import { fieldProjectionStepFor } from './field-projection.js';
import { computeFormExtensions } from './form-extensions.js';
import { fieldRuleCheckFor, forbiddenFieldsOf, type ForbiddenField } from './field-rule-check.js';
import { formatValidator } from './formats.js';
import { familyOf } from './layout-rows.js';
import {
  operatorLayoutDetail,
  operatorLayoutForms,
  operatorLayoutRekeys,
  validateOperatorLayout,
  type FormLayoutRekey,
  type LiveFamilyMembers,
} from './operator-layout.js';
import { sealForms, type FormSealInput, type SealedForms, type SlotWritePermissionRegistration } from './seal.js';
import type { FieldFormatRegistration, FieldSetRegistration } from './types.js';

/**
 * The form registry (`specs/193-admin-form-extensions/` WP-B): one per
 * composed application, shared by every `ModuleContext` (which registers
 * writers and formats into it), the Command Bus (which asks it for an
 * action's field-rule check and slot projection step, through the
 * command-hook registry) and
 * `_lifecycle`'s `GET /api/v1/admin/effective-forms` and
 * `GET /api/v1/admin/form-extensions`.
 *
 * `composeModules` **seals** it after the command-hook registry, handing it
 * the declarations as data; every composition refusal is raised there
 * (`./seal.ts`). After it a registration throws, and the check and the
 * effective forms read a frozen model. Presence is not decided at the seal:
 * it is asked per Command and per memo key, so switching a module off needs
 * no restart (FR-052).
 */

export interface FormRegistryOptions {
  /** Whether a module is effectively present. Defaults to always (unit tests and bare harnesses). */
  readonly isPresent?: (moduleId: string) => boolean;
  /** A number that changes whenever presence does; part of the effective-forms memo key. */
  readonly presenceVersion?: () => number;
  /**
   * `admin_roles`' permission checker, asked by the field-rule check and by
   * `fieldSlotHook`. Required (issue #2202): a composition root passes
   * `containerPermissionChecker` over its composed container, and a root that
   * forgets it fails here rather than refusing every guarded write. A checker
   * that answers `undefined` (`admin_roles` off) fails a guarded write closed.
   */
  readonly permissionChecker: () => AdminPermissionChecker | undefined;
  /** The operator layer (`formLayoutOverrideSource`), when the composition has one. */
  readonly operatorLayer?: () => FormLayoutOverrideSource | undefined;
  readonly log?: { warn(object: Record<string, unknown>, message: string): void };
}

export interface EffectiveForms {
  readonly response: EffectiveFormsResponse;
  /** A quoted digest of the response body. */
  readonly etag: string;
}

const EMPTY_SEALED: SealedForms = {
  fieldSets: new Map(),
  forms: [],
  writersByAction: new Map(),
  slotWritePermissions: new Map(),
  projectionsByAction: new Map(),
  controls: new Map(),
  formats: new Map(),
  warnings: [],
  modules: new Set(),
  erasureActions: new Set(),
  erasures: [],
};

/** One empty operator layer, so a composition without one keeps its memo. */
const NO_ROWS: readonly FormLayoutOverrideRow[] = Object.freeze([]);

export type { FormLayoutRekey, LiveFamilyMembers } from './operator-layout.js';

/**
 * What the owner of the operator layer (`custom_fields`) asks of the form
 * registry (`specs/193-admin-form-extensions/` `operator-form-layout.md`
 * §2 – §4): the composition's judgement of an operator batch, the screen's
 * list and detail over the stored rows, the rows the boot rekey rewrites, and
 * the bump of this process's effective-forms memo after a committed write.
 * Resolved as `formRegistry`; before the seal every form is unknown.
 */
export interface FormLayoutRegistry {
  /** `custom_fields.form_layout.set`'s `422 FORM_LAYOUT_OVERRIDE_INVALID` details; empty when admissible. */
  validateLayout(formId: string, fields: readonly FormLayoutFieldInput[]): FormLayoutOverrideInvalidDetail[];
  /** `GET /api/v1/admin/custom-fields/forms`. */
  layoutForms(rows: readonly FormLayoutOverrideRow[]): FormLayoutListResponse;
  /**
   * `GET /api/v1/admin/custom-fields/forms/:formId`; `undefined` for an
   * undeclared form. With `live` — {@link liveFamilyMembers}' answer — a row on
   * a family member is also judged against the members that exist (D-300.86).
   */
  layoutForm(formId: string, rows: readonly FormLayoutOverrideRow[], live?: LiveFamilyMembers): FormLayoutDetail | undefined;
  /**
   * `specs/193-admin-form-extensions/` D-300.86: the live members of each
   * family of `formId` that has a row in `rows`, from the sources the field
   * set's owner registered (`FieldSetRegistration.familyMembers`), each asked
   * once per call, with no cache. `undefined` when the form is undeclared or
   * absent (no source of an absent owner is asked), has no member row, or no
   * source answered. A source that throws is logged and left out: the notice
   * it feeds is presentation. Optional, so a registry written before it still
   * satisfies this interface; the detail is then judged as before.
   */
  liveFamilyMembers?(formId: string, rows: readonly FormLayoutOverrideRow[]): Promise<LiveFamilyMembers | undefined>;
  /** The rows on a live deprecated alias (FR-099). */
  layoutRekeys(rows: readonly FormLayoutOverrideRow[]): FormLayoutRekey[];
  /** The operator layer changed: this process's next effective-forms read recomputes. */
  bumpLayoutGeneration(): void;
}

/**
 * What a field set's owner asks of the form registry before a write it has not
 * made yet (`specs/193-admin-form-extensions/` T107, issue #2094): which keys
 * the actor may not change under the `writePermission` in force now, asked of
 * the composition's permission checker as the field-rule check asks it. The
 * organization merge preview reads it so the merge screen can lock a choice
 * the start would refuse. Resolved as `formRegistry`.
 */
export interface FieldWritePermissionReader {
  /** Empty for an unknown set, before the seal, and when no key is guarded or every guard is held. */
  forbiddenFields(fieldSetId: string, keys: readonly string[], actor: CommandActor): Promise<readonly ForbiddenField[]>;
}

export class FormRegistry implements FieldRuleCheckSource, FieldProjectionSource, FormLayoutRegistry, FieldWritePermissionReader {
  readonly #options: FormRegistryOptions;
  readonly #writers: { moduleId: string; registration: FieldSetRegistration }[] = [];
  readonly #formats: ({ moduleId: string } & FieldFormatRegistration)[] = [];
  readonly #slotWritePermissions: SlotWritePermissionRegistration[] = [];
  #sealed: SealedForms | undefined;
  #checks = new Map<string, FieldRuleCheck>();
  #projections = new Map<string, FieldProjectionStep>();
  #validateFormat: (format: string, value: string) => boolean = formatValidator(new Map());
  #generation = 0;
  #memo: { key: string; rows: readonly FormLayoutOverrideRow[]; value: EffectiveForms } | undefined;
  #memberSources: ReadonlyMap<string, Readonly<Record<string, () => Promise<readonly string[]>>>> = new Map();

  constructor(options: FormRegistryOptions) {
    // Asked at run time too: an overlay's or a script's JavaScript is not type-checked.
    if (typeof (options as Partial<FormRegistryOptions> | undefined)?.permissionChecker !== 'function') {
      throw new Error(
        '[forms] the form registry was built without a permissionChecker, so no guarded field could ever be written. ' +
          'Pass containerPermissionChecker(container) from @endora-commerce/platform/composition.',
      );
    }
    this.#options = options;
  }

  get isSealed(): boolean {
    return this.#sealed !== undefined;
  }

  #refuseSealed(moduleId: string, what: string): void {
    if (this.#sealed !== undefined) {
      throw new Error(`[forms] the form registry is sealed — module '${moduleId}' tried to register ${what} after composition. Register from registerModule.`);
    }
  }

  /** Called by `ctx.fieldSets`, which stamps the module id. */
  registerFieldSets(moduleId: string, entries: readonly FieldSetRegistration[]): void {
    this.#refuseSealed(moduleId, 'a field set');
    for (const registration of entries) this.#writers.push({ moduleId, registration });
  }

  /** Called by `ctx.fieldFormats`, which stamps the module id. */
  registerFormats(moduleId: string, entries: readonly FieldFormatRegistration[]): void {
    this.#refuseSealed(moduleId, 'a field format');
    for (const entry of entries) this.#formats.push({ moduleId, id: entry.id, validate: entry.validate });
  }

  /**
   * Called by `ctx.commandHooks` for every `fieldSlotHook` entry (issue #2099,
   * D-300.91): the codes the hook enforces — `{}` when it names none — judged
   * at the seal and served as the effective forms' `slotPermissions`.
   */
  registerSlotWritePermissions(moduleId: string, actions: readonly string[], writePermissions: Readonly<Record<string, string>>): void {
    this.#refuseSealed(moduleId, 'a slot write permission');
    this.#slotWritePermissions.push({ moduleId, actions: [...actions], writePermissions: { ...writePermissions } });
  }

  /**
   * Judge every declaration and registration against the composition, once.
   * Throws the first refusal; answers the warnings (deprecated targets), which
   * the composer logs.
   */
  seal(input: Omit<FormSealInput, 'writers' | 'formats' | 'slotWritePermissions'>): readonly FormCompositionWarning[] {
    if (this.#sealed !== undefined) throw new Error('[forms] the form registry is already sealed.');
    const sealed = sealForms({
      ...input,
      slotWritePermissions: this.#slotWritePermissions,
      writers: this.#writers.map(({ moduleId, registration }) => ({
        moduleId,
        set: registration.set,
        writers: registration.writers,
        ...(registration.erasures === undefined ? {} : { erasures: registration.erasures }),
        ...(registration.familyMembers === undefined ? {} : { familyMembers: registration.familyMembers }),
      })),
      formats: this.#formats,
    });
    // D-300.86: the owners' sources of each family's live members, kept for the operator detail.
    const memberSources = new Map<string, Readonly<Record<string, () => Promise<readonly string[]>>>>();
    for (const { registration } of this.#writers) {
      if (registration.familyMembers !== undefined) memberSources.set(registration.set.id, registration.familyMembers);
    }
    this.#memberSources = memberSources;
    this.#validateFormat = formatValidator(sealed.formats);
    const deps = {
      isPresent: this.#options.isPresent ?? ((): boolean => true),
      permissionChecker: this.permissionChecker,
      validateFormat: this.#validateFormat,
    };
    const checks = new Map<string, FieldRuleCheck>();
    for (const [action, writers] of sealed.writersByAction) {
      const check = fieldRuleCheckFor(writers, deps);
      if (check !== undefined) checks.set(action, check);
    }
    this.#checks = checks;
    const projections = new Map<string, FieldProjectionStep>();
    for (const [action, plans] of sealed.projectionsByAction) {
      projections.set(action, fieldProjectionStepFor(action, plans, { isPresent: deps.isPresent }));
    }
    this.#projections = projections;
    this.#sealed = sealed;
    return sealed.warnings;
  }

  /**
   * The declared erasure actions the seal validated (D-300.54) — a field
   * set's `erasures` and a manifest's `erasureActions`
   * (`specs/189-command-middleware/` D-296.13); empty before the seal. The composer hands them to the command-middleware seal, which it
   * runs after this one (`specs/189-command-middleware/` D-296.11).
   */
  erasureActions(): ReadonlySet<string> {
    return (this.#sealed ?? EMPTY_SEALED).erasureActions;
  }

  /**
   * The same erasures with the module that declared each (the field set's
   * owner, or the module whose manifest lists it, which the seal checked runs
   * the action); empty before the seal. The
   * composer seals the erasure-grant registry from them
   * (`specs/189-command-middleware/` D-296.12).
   */
  erasureDeclarations(): readonly { readonly action: string; readonly moduleId: string }[] {
    return (this.#sealed ?? EMPTY_SEALED).erasures;
  }

  /**
   * {@link FieldRuleCheckSource}: the checker a `writePermission` is asked of —
   * by the field-rule check, and through the Command Bus by `fieldSlotHook`.
   */
  get permissionChecker(): () => AdminPermissionChecker | undefined {
    return this.#options.permissionChecker;
  }

  /** {@link FieldWritePermissionReader}: the check's own `writePermission` answer, over the sealed set. */
  async forbiddenFields(fieldSetId: string, keys: readonly string[], actor: CommandActor): Promise<readonly ForbiddenField[]> {
    const set = this.#sealed?.fieldSets.get(fieldSetId);
    if (set === undefined) return [];
    return forbiddenFieldsOf(set, keys, actor, {
      isPresent: this.#options.isPresent ?? ((): boolean => true),
      permissionChecker: this.permissionChecker,
    });
  }

  /** {@link FieldRuleCheckSource}: one map lookup; `undefined` before the seal and for an action with no rule. */
  fieldRuleCheck(action: string): FieldRuleCheck | undefined {
    return this.#checks.get(action);
  }

  /**
   * {@link FieldProjectionSource} (`specs/193-admin-form-extensions/` issue
   * #2080): one map lookup; `undefined` before the seal and for an action no
   * slot projection names.
   */
  fieldProjection(action: string): FieldProjectionStep | undefined {
    return this.#projections.get(action);
  }

  /** A platform or registered module format's validator; `false` for a format nobody validates. */
  validateFormat(format: string, value: string): boolean {
    return this.#validateFormat(format, value);
  }

  validateLayout(formId: string, fields: readonly FormLayoutFieldInput[]): FormLayoutOverrideInvalidDetail[] {
    return validateOperatorLayout(this.#sealed ?? EMPTY_SEALED, this.#isPresent, formId, fields);
  }

  layoutForms(rows: readonly FormLayoutOverrideRow[]): FormLayoutListResponse {
    return operatorLayoutForms(this.#sealed ?? EMPTY_SEALED, this.#isPresent, rows);
  }

  layoutForm(formId: string, rows: readonly FormLayoutOverrideRow[], live?: LiveFamilyMembers): FormLayoutDetail | undefined {
    return operatorLayoutDetail(this.#sealed ?? EMPTY_SEALED, this.#isPresent, formId, rows, live);
  }

  async liveFamilyMembers(formId: string, rows: readonly FormLayoutOverrideRow[]): Promise<LiveFamilyMembers | undefined> {
    const sealed = this.#sealed;
    const form = sealed?.forms.find((candidate) => candidate.id === formId);
    if (sealed === undefined || form === undefined) return undefined;
    const set = sealed.fieldSets.get(form.fieldSet)!;
    // The owner's off-state wins (`owner-absent`): an absent module's source is never asked.
    if (!this.#isPresent(set.ownerModuleId) || !this.#isPresent(form.moduleId)) return undefined;
    const sources = this.#memberSources.get(set.id);
    if (sources === undefined) return undefined;
    const families = new Set<string>();
    for (const row of rows) {
      if (row.formId !== formId) continue;
      const family = familyOf(set, form, row.fieldKey);
      if (family !== null && sources[family] !== undefined) families.add(family);
    }
    const live = new Map<string, ReadonlySet<string>>();
    for (const family of [...families].sort()) {
      try {
        live.set(family, new Set(await sources[family]!()));
      } catch (error) {
        this.#options.log?.warn({ err: error, formId, family }, '[forms] a family’s live members could not be read; its member rows are judged without them');
      }
    }
    return live.size === 0 ? undefined : live;
  }

  layoutRekeys(rows: readonly FormLayoutOverrideRow[]): FormLayoutRekey[] {
    return operatorLayoutRekeys(this.#sealed ?? EMPTY_SEALED, rows);
  }

  get #isPresent(): (moduleId: string) => boolean {
    return this.#options.isPresent ?? ((): boolean => true);
  }

  /**
   * `GET /api/v1/admin/form-extensions`' body (`form-extensions-screen.md` §1):
   * every sealed form and every module's override on it, with presence read
   * live. No memo — the sealed model is frozen — and no operator layer. Before
   * the seal, `{ forms: [] }`.
   */
  formExtensions(): FormExtensionsResponse {
    return computeFormExtensions(this.#sealed ?? EMPTY_SEALED, this.#isPresent);
  }

  /** The operator layer changed (`b2b:form-layout:changed`): the next read recomputes. */
  bumpLayoutGeneration(): void {
    this.#generation += 1;
    this.#memo = undefined;
  }

  get layoutGeneration(): number {
    return this.#generation;
  }

  /**
   * `GET /api/v1/admin/effective-forms`' body: memoised per (presence snapshot,
   * layout generation, operator rows). The operator layer is asked on every
   * read — it is the provider's in-process cache — and the memo holds while it
   * answers the same array, so the only staleness bound is the provider's own
   * TTL (SC-008, FR-097), never a second one stacked on it. Before the seal — a
   * composition that declares no forms has nothing to seal against — it is
   * empty.
   */
  async effectiveForms(): Promise<EffectiveForms> {
    const rows = await this.#operatorRows();
    const key = `${this.#options.presenceVersion?.() ?? 0}:${this.#generation}`;
    if (this.#memo !== undefined && this.#memo.key === key && this.#memo.rows === rows) return this.#memo.value;
    const value = this.#compute(rows);
    this.#memo = { key, rows, value };
    return value;
  }

  #compute(rows: readonly FormLayoutOverrideRow[]): EffectiveForms {
    const sealed = this.#sealed ?? EMPTY_SEALED;
    const response = computeEffectiveForms(sealed, this.#options.isPresent ?? ((): boolean => true), rows);
    const etag = `"${createHash('sha256').update(JSON.stringify(response)).digest('base64url')}"`;
    return { response, etag };
  }

  /**
   * The operator rows, or none. Presentation only (FR-100), so a layer that
   * cannot be read degrades the forms to code and core rather than failing
   * every admin screen — `operator-form-layout.md` §4's fail-open.
   */
  async #operatorRows(): Promise<readonly FormLayoutOverrideRow[]> {
    if (this.#sealed === undefined || this.#sealed.forms.length === 0) return NO_ROWS;
    let source: FormLayoutOverrideSource | undefined;
    try {
      source = this.#options.operatorLayer?.();
      return source === undefined ? NO_ROWS : await source.listAll();
    } catch (error) {
      this.#options.log?.warn({ err: error }, '[forms] the operator form layout could not be read; serving code and core');
      return NO_ROWS;
    }
  }
}
