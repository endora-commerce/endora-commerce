import type { FieldSetDeclaration, HookableActionRef } from '@endora-commerce/contracts';

/**
 * What an owner registers through `ctx.fieldSets` and `ctx.fieldFormats`
 * (`specs/193-admin-form-extensions/` `contracts/field-rules.md` §2,
 * `input-controls.md` §1) — the backend half of a field set.
 */

/** The field values one write leaves, and what it was before (or what changed). */
export type FieldProjection =
  | {
      /** `null` on create. */
      readonly before: Readonly<Record<string, unknown>> | null;
      readonly after: Readonly<Record<string, unknown>>;
    }
  | {
      readonly after: Readonly<Record<string, unknown>>;
      /**
       * The keys whose value this write set or cleared. For hook data that
       * carries no before-state (`changedFields`), field-rules.md §2.
       */
      readonly changed: readonly string[];
    };

/**
 * One saved scope of a scoped writer (FR-124). `scope` is `null` for the
 * global value — the only one a tightened `required` binds — and otherwise a
 * label for the scope, which nothing reads but a diagnostic.
 */
export type FieldScopedProjection = FieldProjection & { readonly scope: string | null };

// A ref's data types are the owner's; `any` is the bound that lets any ref through.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyHookableActionRef = HookableActionRef<any, any>;

/** One action that writes the field set's entity (field-rules.md §2). */
export interface FieldSetWriter {
  /**
   * The action. A hookable action that offers `beforeCommit`, or — with
   * `ruleCheckOnly` — a module-local action that is **not** declared hookable.
   */
  readonly on: AnyHookableActionRef;
  /**
   * FR-113: a Command that a stored-revert undo reverses runs under an action
   * of its own that is never hookable. It admits the field-rule check alone,
   * and must still supply `hookData`.
   */
  readonly ruleCheckOnly?: boolean;
  /** FR-124: `project` returns one entry per saved scope. */
  readonly scoped?: boolean;
  readonly mode: 'create' | 'update';
  /**
   * Pure: the Command's hook data → field values. Keys outside the set are
   * ignored. A scoped writer returns an array, one entry per saved scope.
   */
  readonly project: (data: unknown) => FieldProjection | readonly FieldScopedProjection[];
  /** The keys this writer can change **and projects**; nothing else is checked on it. */
  readonly writes: readonly string[];
  /**
   * `specs/193-admin-form-extensions/` issue #2080, D-300.73: the owner's
   * consent that a slot projection may derive a `writes` key into this writer's
   * input before `run`. Its Command then implements `fieldInput`
   * (`hookable-writers.md` §4 item 6). Hookable writers only: the seal refuses
   * it on a `ruleCheckOnly` one, which carries no `extensions`.
   */
  readonly derivedInput?: true;
}

/** One `ctx.fieldSets` entry: the owner's own field set, its writers and its erasures. */
export interface FieldSetRegistration {
  readonly set: FieldSetDeclaration;
  readonly writers: readonly FieldSetWriter[];
  /**
   * The owner's erasures of the entity (`specs/193-admin-form-extensions/`
   * D-300.54; constitution 4.7.0 XV): Commands that remove or overwrite
   * personal data to meet a legal or retention obligation. An erasure is never
   * a writer, so no narrowed validation, `requiredWhen` or `writePermission`
   * refuses it; it still runs on the Command Bus and is audited (XIII). Only
   * the set's owner registers the set, so only the owner declares one. A
   * declared erasure that is also a writer of the set is refused
   * (`erasure-is-writer`), and so is one whose action is not the owner's
   * (`erasure-owner-mismatch`) or whose `objectType` is not the one every
   * writer of the set writes (`erasure-object-type-mismatch`). It does not
   * count as a writer for `accepts-unenforceable`.
   */
  readonly erasures?: readonly { readonly action: string; readonly objectType: string }[];
  /**
   * `specs/193-admin-form-extensions/` D-300.86: per family key the set
   * declares (`'attributeValues.*'`), a source of its live members, as full
   * keys (`'attributeValues.color'`). Members are data, so only the owner
   * knows which exist. Read by the operator screen's detail alone, once per
   * request and only for a form with a row on a member, on the owner's own
   * forked `EntityManager`; never by the effective forms or the field-rule
   * check. A key that is not a family of the set is refused at the seal
   * (`unknown-field`). A source that throws is logged and treated as absent.
   */
  readonly familyMembers?: Readonly<Record<string, () => Promise<readonly string[]>>>;
}

/** One `ctx.fieldFormats` entry: a module format's server validator (FR-033). */
export interface FieldFormatRegistration {
  /** `<moduleId>.<name>`, where `<moduleId>` is the registering module. */
  readonly id: string;
  readonly validate: (value: string) => boolean;
}
