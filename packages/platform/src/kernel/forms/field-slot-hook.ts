import {
  ERROR_CODES,
  type FieldKeyOf,
  type FieldSetDeclaration,
  type FieldSlotInputInvalidDetail,
  type FieldValueOf,
  type FieldWriteForbiddenDetail,
  type HookableActionRef,
} from '@endora-commerce/contracts';
import type { z } from 'zod';
import { currentFieldPermissionChecker } from '../../commands/hooks/field-permission.js';
import type { CommandHookContext, CommandHookEntry, SlotProjectionDeclaration } from '../../commands/hooks/types.js';
import { HttpError } from '../../http/error-envelope.js';
import { forbiddenDetail } from './field-rule-check.js';
import { FIELD_RULE_ERROR_MESSAGES } from './messages.js';
import { forbiddenReason } from './permissions.js';

/**
 * The write half of a slot field (`specs/193-admin-form-extensions/` FR-014,
 * `contracts/field-slots.md` §4): a module's value travels in the host
 * Command's `extensions.<moduleId>`, and this builds the `beforeCommit` hooks
 * that validate it, write it to the module's own storage and note the change
 * on the owner's one audit entry. Hand the result to `ctx.commandHooks`.
 *
 * - The schema must accept `{}`: a slot value is never required, so an
 *   operator may hide the slot (D-300.17). One that refuses it throws
 *   {@link FieldSlotValueRequiredError} here, while the module registers.
 * - An absent slice is a no-op: the host write did not touch the module's fields.
 * - An invalid slice is `422 FIELD_SLOT_INPUT_INVALID`, each issue at
 *   `extensions.<moduleId>.<key>` so the form puts it on the field.
 * - `write` returns the names of the fields it changed. A changed key whose
 *   `writePermissions` code the actor lacks is `403 FIELD_WRITE_FORBIDDEN` —
 *   asked after the write, so a key the write left as it was costs no
 *   permission, and thrown, so the whole Command rolls back. It is asked of
 *   the checker the Command Bus hands the hook, the form registry's (#2103).
 * - The changed names go to `noteAuditChanges`.
 *
 * ```ts
 * ctx.commandHooks(fieldSlotHook({
 *   id: 'erp-code',
 *   on: [ORGANIZATION_HOOKABLE_ACTIONS.create, ORGANIZATION_HOOKABLE_ACTIONS.adminPatch],
 *   schema: z.strictObject({ code: z.string().max(16).optional() }),
 *   write: async ({ em, objectId }, slice) => { … upsert the side row … return ['code']; },
 * }));
 * ```
 */
/**
 * One projection of a slot key onto a core key (`specs/193-admin-form-extensions/`
 * issue #2080, `contracts/field-slots.md` §4.1, D-300.72), typed at `from`
 * and `key`: `project` takes the slice's value at `from` and answers a value of
 * the core field, as `FieldValueOf` types it.
 */
export interface FieldSlotProjection<
  Slice,
  F extends FieldSetDeclaration,
  From extends keyof Slice & string = keyof Slice & string,
  K extends FieldKeyOf<F> = FieldKeyOf<F>,
> {
  /** The core key replaced: a live key of the field set, never an alias or a family member. */
  readonly key: K;
  /** The slot's own local key whose value projects. */
  readonly from: From;
  /**
   * Pure. The slot value (`null` when cleared or never set) → the core value.
   * `undefined` means "no projection": the core field is left as the write
   * leaves it, and nothing is refused.
   */
  readonly project: (value: Exclude<Slice[From], undefined> | null) => FieldValueOf<F, K> | null | undefined;
  /**
   * The stored slot value, read on the Command's `em` after `run`, for the
   * agreement check; `null` when none. Called only on an update that changes
   * `key` without sending `from`.
   */
  readonly current: (ctx: CommandHookContext<unknown>) => Promise<Exclude<Slice[From], undefined> | null>;
}

/** Every (from, key) pairing of `Slice` and `F`, so an entry literal is typed at its own `from` and `key`. */
export type FieldSlotProjectionEntry<Slice, F extends FieldSetDeclaration> = {
  [From in keyof Slice & string]: { [K in FieldKeyOf<F>]: FieldSlotProjection<Slice, F, From, K> }[FieldKeyOf<F>];
}[keyof Slice & string];

/** `fieldSlotHook`'s `projects`: the replacement pattern's projection onto core fields (issue #2080). */
export interface FieldSlotProjections<Slice, F extends FieldSetDeclaration> {
  /** The published field-set declaration, e.g. `ORGANIZATION_FIELD_SET`. Its `id` names the set. */
  readonly fieldSet: F;
  /** A code this module declares in its manifest `errorCodes` and translates (D-300.74). */
  readonly mismatchCode: string;
  /** At least one. */
  readonly entries: readonly FieldSlotProjectionEntry<Slice, F>[];
  /**
   * Every other writer of a projected key, outside `on`, hookable or
   * rule-check-only, with a non-empty reason (owner ruling D-300.80). The
   * projection does not hold these writers: they write the core key as in bare
   * core, so the slot value and the core field may part there. Listing them
   * makes the gap a declared one, and the divergence report shows each. The
   * seal refuses a projection that leaves one out (`projection-unlisted-writer`),
   * and an entry that is no such writer (`projection-unprojected-unknown`).
   */
  readonly unprojected?: readonly { readonly action: string; readonly reason: string }[];
}

export interface FieldSlotHookSpec<S extends z.ZodType, F extends FieldSetDeclaration = FieldSetDeclaration> {
  /** Kebab-case. With one writer it is the hook id; with several, each id is suffixed with the action. */
  readonly id: string;
  /** The field set's writers this slot extends; slot fields attach to hookable writers only. */
  // A ref's data types are the owner's; `any` is the bound that lets any ref through.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly on: readonly HookableActionRef<any, any>[];
  /**
   * The slice: `{ <localKey>: value }`, every key optional (a partial write).
   * A schema that refuses `{}` is refused at registration (D-300.17).
   */
  readonly schema: S;
  /** Local key → the permission code a change to it needs. */
  readonly writePermissions?: Readonly<Record<string, string>>;
  /** Write the slice to the module's own storage on `ctx.em`; answer the names of the fields it changed. */
  readonly write: (ctx: CommandHookContext<unknown>, slice: z.infer<S>) => Promise<readonly string[]>;
  /**
   * The replacement pattern's projection onto core fields (`field-slots.md`
   * §4.1, D-300.72). Absent: none. With it, the Command Bus derives each core
   * key from the slot value in the host's own Command, before `capture`, and
   * holds a core value written without the slot value to the stored one.
   */
  readonly projects?: FieldSlotProjections<z.infer<S>, F>;
}

const slug = (action: string): string => action.replace(/[._]+/gu, '-');

/**
 * A slot's `schema` refuses `{}` (D-300.17, `field-slots.md` §4). A slot value
 * is never required: an operator may hide a slot, and the form never submits
 * a hidden one, so a schema that requires a key would make every write of the
 * host fail. Thrown while the module registers, so composition names the module.
 */
export class FieldSlotValueRequiredError extends Error {
  override readonly name = 'FieldSlotValueRequiredError';
  constructor(readonly hookId: string) {
    super(
      `[forms] fieldSlotHook '${hookId}': its schema refuses {}, so a write that leaves the slot out would fail. ` +
        'A slot value is never required (an operator may hide the slot): make every key optional. ' +
        'A value every write must carry is a core field, through the replacement pattern.',
    );
  }
}

/** `422 FIELD_SLOT_INPUT_INVALID`, each issue at `extensions.<moduleId>.<path>`. */
export function slotInputInvalid(moduleId: string, issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string; readonly keys?: readonly string[] }[]): HttpError {
  const details: FieldSlotInputInvalidDetail[] = issues.map((issue) => {
    const path = issue.path.map(String);
    return { path: ['extensions', moduleId, ...path].join('.'), issue: issue.message };
  });
  return new HttpError(422, ERROR_CODES.FIELD_SLOT_INPUT_INVALID, FIELD_RULE_ERROR_MESSAGES.FIELD_SLOT_INPUT_INVALID, details);
}

/**
 * `422 FIELD_SLOT_INPUT_INVALID` for a slot module's own refusal in `write`
 * (`specs/193-admin-form-extensions/` `contracts/field-slots.md` §4,
 * D-300.59): a cross-key invariant checked against the stored row merged with
 * the incoming keys. One `details[]` entry per key, in the order given, at
 * `extensions.<moduleId>.<key>` — the shape a schema refusal has, so the admin
 * kit says it at the field that was saved.
 *
 * ```ts
 * if (merged.to < merged.from) throw fieldSlotInputInvalid(ctx.module.id, [{ key: 'to', message: 'The end comes after the start.' }]);
 * ```
 */
export function fieldSlotInputInvalid(moduleId: string, issues: readonly { readonly key: string; readonly message: string }[]): HttpError {
  return slotInputInvalid(
    moduleId,
    issues.map((issue) => ({ path: [issue.key], message: issue.message })),
  );
}

/**
 * The `writePermissions` a {@link fieldSlotHook} entry carries, under a symbol
 * private to the platform (issue #2099, D-300.91): `ctx.commandHooks` hands it
 * to the form registry, which judges it at the seal and serves it to the admin
 * as the effective forms' `slotPermissions`. Not exported from any barrel, so
 * no published type changes; an entry built by hand carries none.
 */
const SLOT_WRITE_PERMISSIONS: unique symbol = Symbol('fieldSlotHook.writePermissions');

export function fieldSlotHook<S extends z.ZodType, F extends FieldSetDeclaration = FieldSetDeclaration>(
  spec: FieldSlotHookSpec<S, F>,
): CommandHookEntry[] {
  if (!spec.schema.safeParse({}).success) throw new FieldSlotValueRequiredError(spec.id);
  for (const { action, reason } of spec.projects?.unprojected ?? []) {
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      throw new Error(
        `[forms] fieldSlotHook '${spec.id}': unprojected '${action}' has no reason. ` +
          'Say why this writer of the projected key is left unprojected: the divergence report shows it (D-300.80).',
      );
    }
  }
  // One declaration, the same object on every entry: the hook registry
  // collects one record per `fieldSlotHook` call (issue #2080).
  const slotProjection: SlotProjectionDeclaration | undefined =
    spec.projects === undefined
      ? undefined
      : Object.freeze({
          hookId: spec.id,
          on: Object.freeze(spec.on.map((ref) => ref.action)),
          schema: spec.schema as SlotProjectionDeclaration['schema'],
          fieldSet: spec.projects.fieldSet,
          mismatchCode: spec.projects.mismatchCode,
          entries: Object.freeze(spec.projects.entries.map((entry) => Object.freeze({ ...entry }) as unknown as SlotProjectionDeclaration['entries'][number])),
          ...(spec.projects.unprojected === undefined
            ? {}
            : { unprojected: Object.freeze(spec.projects.unprojected.map((writer) => Object.freeze({ action: writer.action, reason: writer.reason }))) }),
        });
  const handler = async (ctx: CommandHookContext<unknown>): Promise<void> => {
    if (ctx.extension === undefined) return;
    const moduleId = ctx.module.id;
    const parsed = spec.schema.safeParse(ctx.extension);
    if (!parsed.success) throw slotInputInvalid(moduleId, parsed.error.issues);
    const changed = await spec.write(ctx, parsed.data as z.infer<S>);
    const checker = currentFieldPermissionChecker();
    const forbidden: FieldWriteForbiddenDetail[] = [];
    for (const key of [...new Set(changed)].sort()) {
      const permission = spec.writePermissions?.[key];
      if (permission === undefined) continue;
      if (checker === undefined) {
        // Issue #2202 — a composition defect, not the actor's: said as one, and still nothing is written.
        throw new Error(
          `[forms] fieldSlotHook of module '${moduleId}' guards '${key}' with '${permission}', but the Command Bus that ran it was ` +
            'handed no permission checker. Compose its hook registry with a FormRegistry (`useFieldRuleCheck`).',
        );
      }
      const reason = await forbiddenReason(ctx.actor, permission, checker);
      if (reason !== null) forbidden.push(forbiddenDetail(`extensions.${moduleId}.${key}`, permission, reason));
    }
    if (forbidden.length > 0) {
      throw new HttpError(403, ERROR_CODES.FIELD_WRITE_FORBIDDEN, FIELD_RULE_ERROR_MESSAGES.FIELD_WRITE_FORBIDDEN, forbidden as unknown as Record<string, unknown>);
    }
    if (changed.length > 0) ctx.noteAuditChanges(changed);
  };
  return spec.on.map((ref): CommandHookEntry => {
    const entry: CommandHookEntry = {
      id: spec.on.length === 1 ? spec.id : `${spec.id}-${slug(ref.action)}`,
      on: ref,
      phase: 'beforeCommit',
      handler,
      ...(slotProjection === undefined ? {} : { slotProjection }),
    };
    // Issue #2099: what `ctx.commandHooks` forwards to the form registry. Set
    // without `writePermissions` too (as `{}`): the seal needs every action a
    // module's slot hooks cover to refuse a key guarded on only some of them.
    Object.defineProperty(entry, SLOT_WRITE_PERMISSIONS, { value: { ...(spec.writePermissions ?? {}) } });
    return entry;
  });
}

/**
 * An entry's {@link fieldSlotHook} `writePermissions` — `{}` for a slot hook
 * that names none — or `undefined` for an entry `fieldSlotHook` did not build.
 */
export function slotWritePermissionsOf(entry: CommandHookEntry): Readonly<Record<string, string>> | undefined {
  return (entry as { readonly [SLOT_WRITE_PERMISSIONS]?: Readonly<Record<string, string>> })[SLOT_WRITE_PERMISSIONS];
}
