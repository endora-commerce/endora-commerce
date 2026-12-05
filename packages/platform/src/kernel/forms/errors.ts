/**
 * Composition refusals of the form registry (`specs/193-admin-form-extensions/`
 * FR-021, `contracts/field-overrides.md` §3, `form-field-declaration.md` §2 –
 * §3, `field-rules.md` §2, `input-controls.md` §2 – §3). Each names the module,
 * the field set, the field and the remedy, and is thrown before the first boot
 * hook.
 */

/** Every code {@link FormCompositionError} is raised with. */
export const FORM_COMPOSITION_CODES = [
  // Owner side.
  'duplicate-field-set',
  'duplicate-form',
  'unknown-field-set',
  'form-owner-not-a-dependency',
  'foreign-field-set-registration',
  'duplicate-field-set-registration',
  'writer-not-hookable',
  'rule-check-only-writer-hookable',
  /** A writer's action is neither the owner's nor a dependency's (field-rules.md §2, issue #2030). */
  'writer-owner-not-a-dependency',
  /** Two modules list one action in `ruleCheckActions` (field-rules.md §2). */
  'duplicate-rule-check-action',
  /** A `ruleCheckActions` entry is a hookable action of some module (field-rules.md §2, FR-113). */
  'rule-check-action-hookable',
  /** Two modules declare hookable actions in one namespace (field-rules.md §2). */
  'shared-action-namespace',
  'accepts-unenforceable',
  /** An action the owner declares an erasure is also a writer of the set (field-rules.md §2, D-300.54). */
  'erasure-is-writer',
  /** A declared erasure's action is not the field set owner's (field-rules.md §2, issue #2105). */
  'erasure-owner-mismatch',
  /** A declared erasure's objectType is not the one every writer of the set writes (field-rules.md §2, issue #2105). */
  'erasure-object-type-mismatch',
  /** Two modules list one action in manifest `erasureActions` (`specs/189-command-middleware/` D-296.13). */
  'duplicate-erasure-action',
  /** A manifest `erasureActions` entry is also a field set's declared erasure (`specs/189-command-middleware/` D-296.13). */
  'erasure-declared-twice',
  // Both sides.
  'unknown-field',
  'unknown-permission',
  // Overrides.
  'unknown-form',
  'unknown-section',
  'override-not-accepted',
  'hidden-required-field',
  'default-on-hidden',
  'default-type-mismatch',
  'required-not-fillable',
  'override-loosens-rule',
  'override-contradiction',
  /** A merged tightening rejects a value the owner declares its system paths write (`systemValues`, D-300.31). */
  'rule-excludes-system-value',
  'override-conflict',
  'control-type-mismatch',
  /** An override's `validation.format` names a format other than its control's own (FR-033). */
  'control-format-conflict',
  'unknown-control',
  'format-without-validator',
  'condition-foreign-field',
  'foreign-override',
  'override-owner-not-a-dependency',
  'package-form-override-not-granted',
  'invalid-form-override-grant',
  // Formats.
  'foreign-field-format',
  'duplicate-field-format',
  // Slot fields (field-slots.md §4, issue #2099, D-300.91).
  /** Two `fieldSlotHook`s of one module give one slot key of one field set different `writePermissions` codes. */
  'slot-write-permission-conflict',
  /** A `fieldSlotHook` `writePermissions` code that neither the module nor a module it depends on declares. */
  'undeclared-slot-write-permission',
  /**
   * A slot key guarded by `writePermissions` on some of the actions its
   * module's `fieldSlotHook`s cover for a field set and not on others: the form
   * would lock the field while an unguarded writer accepts it.
   */
  'partial-slot-write-permission',
  // Slot projections (issue #2080, D-300.72 to D-300.76, D-300.80).
  /** A projection's key is not a live key of its field set, or the field set is not composed. */
  'projection-unknown-field',
  /** A projection's `from` is not a key of the slot schema's shape. */
  'projection-unknown-slot-key',
  /** No action of the hook's `on` is a writer of the field set that writes the key. */
  'projection-never-written',
  /** An action of `on` is a scoped writer that writes the key: a projection is global only (FR-127). */
  'projection-scoped-writer',
  /** An action of `on` writes the key, and its writer does not register `derivedInput`. */
  'projection-writer-not-derivable',
  /** Two projections name one `<fieldSet>.<key>`, whatever their modules, `on` and presence. */
  'projection-conflict',
  /** A rule-check-only writer registers `derivedInput`; it carries no `extensions`. */
  'derived-input-rule-check-only',
  /** A projection's `mismatchCode` is not in its module's manifest `errorCodes`. */
  'projection-code-undeclared',
  /** A writer of a projected key is neither in the hook's `on` nor in `unprojected` (D-300.80). */
  'projection-unlisted-writer',
  /** An `unprojected` action is no writer of a projected key, is in `on`, or is listed twice (D-300.80). */
  'projection-unprojected-unknown',
] as const;
export type FormCompositionCode = (typeof FORM_COMPOSITION_CODES)[number];

/** What a refusal is about: the declaring module, and the field set and field when there is one. */
export interface FormCompositionSubject {
  readonly moduleId: string;
  readonly fieldSet?: string | undefined;
  readonly field?: string | undefined;
}

export class FormCompositionError extends Error {
  readonly code: FormCompositionCode;
  readonly moduleId: string;
  readonly fieldSet: string | undefined;
  readonly field: string | undefined;
  readonly remedy: string;

  constructor(code: FormCompositionCode, subject: FormCompositionSubject, problem: string, remedy: string) {
    const where = [
      `module '${subject.moduleId}'`,
      ...(subject.fieldSet === undefined ? [] : [`field set '${subject.fieldSet}'`]),
      ...(subject.field === undefined ? [] : [`field '${subject.field}'`]),
    ].join(', ');
    super(`[forms] ${code}: ${problem} (${where}). ${remedy}`);
    this.name = 'FormCompositionError';
    this.code = code;
    this.moduleId = subject.moduleId;
    this.fieldSet = subject.fieldSet;
    this.field = subject.field;
    this.remedy = remedy;
  }
}

/**
 * An installed package (origin `package`) overrides a field of a field set it
 * holds no grant for (D-300.2, FR-051). A grant is the deployment's decision,
 * so the remedy is in the deployment's `divergence.ts`.
 */
export class PackageFormOverrideNotGrantedError extends FormCompositionError {
  constructor(moduleId: string, fieldSet: string, field: string) {
    super(
      'package-form-override-not-granted',
      { moduleId, fieldSet, field },
      `the installed package overrides a field of '${fieldSet}', and the deployment grants it no override on that field set`,
      `Grant it in the deployment's divergence.ts — formOverrideGrants: { '${fieldSet}': [{ moduleId: '${moduleId}', ` +
        "packageName: '<installed package name>', reason: '…' }] } — or remove the override from the package.",
    );
    this.name = 'PackageFormOverrideNotGrantedError';
  }
}

/**
 * Why a `formOverrideGrants` entry is refused (`field-overrides.md` §4, 189
 * `module-origin.md` §5). An unused grant is not one of them since the owner
 * ruling of 2026-12-01: `check:admin-forms` refuses it (`unused-grant`, #2098).
 */
export type FormOverrideGrantIssue = 'unknown-field-set' | 'unknown-module' | 'not-a-package' | 'package-name-mismatch';

const GRANT_REMEDIES: Readonly<Record<FormOverrideGrantIssue, string>> = {
  'unknown-field-set': 'Name a field set some composed module declares, or remove the grant.',
  'unknown-module': 'Name a module this deployment composes, or remove the grant.',
  'not-a-package':
    'A grant is for an installed package only: a deployment module may override within accepts without one, and a core module may not override another module’s field set.',
  'package-name-mismatch': 'Write the name in the installed package’s own package.json; a grant matches on the module id and the package name.',
};

export class InvalidFormOverrideGrantError extends FormCompositionError {
  readonly issue: FormOverrideGrantIssue;

  constructor(issue: FormOverrideGrantIssue, moduleId: string, fieldSet: string, problem: string) {
    super('invalid-form-override-grant', { moduleId, fieldSet }, `the deployment's formOverrideGrants entry is refused (${issue}): ${problem}`, GRANT_REMEDIES[issue]);
    this.name = 'InvalidFormOverrideGrantError';
    this.issue = issue;
  }
}

/** A non-fatal finding of the seal: logged, and listed by the divergence report as `deprecated`. */
export interface FormCompositionWarning {
  readonly code: 'deprecated-target';
  readonly moduleId: string;
  readonly fieldSet: string;
  readonly field: string;
  readonly message: string;
}
