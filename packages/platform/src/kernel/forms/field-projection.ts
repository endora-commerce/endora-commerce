import { ERROR_CODES, type FieldSlotInputInvalidDetail, type ModuleErrorCode } from '@endora-commerce/contracts';
import { fieldInputMissing, fieldProjectionInvalid, hookLabel } from '../../commands/hooks/errors.js';
import type {
  CommandHookContext,
  FieldAgreementContext,
  FieldProjectionRun,
  FieldProjectionStep,
  FieldProjectionStepContext,
  SlotProjectionEntry,
} from '../../commands/hooks/types.js';
import { HttpError } from '../../http/error-envelope.js';
import { localizableDetail } from '../../http/localizable-detail.js';
import { changedKeys } from './field-rule-check.js';
import { slotInputInvalid } from './field-slot-hook.js';
import { FIELD_RULE_ERROR_MESSAGES, FIELD_RULE_MESSAGES_MODULE, FIELD_SLOT_SENTENCES, fieldSlotKey } from './messages.js';
import type { SealedProjection } from './seal.js';
import type { FieldProjection } from './types.js';

/**
 * The slot projection (`specs/193-admin-form-extensions/` issue #2080, FR-017,
 * D-300.73 to D-300.78; `contracts/field-slots.md` §4.1), one step per action
 * a projection names. The Command Bus asks it in `execute`, after the
 * extension claim and before `capture`:
 *
 *  1. each present projecting module's slice is parsed with its slot schema
 *     (`422 FIELD_SLOT_INPUT_INVALID`, before anything is written);
 *  2. each entry whose `from` the slice carries is projected; `undefined` is
 *     no projection;
 *  3. on an action whose writer does not write the key, a defined projection is
 *     refused at the slot's path (D-300.75);
 *  4. a core value the caller also sent must agree, or the module's
 *     `mismatchCode` refuses it at the core key (D-300.74);
 *  5. the rest goes to the owner's `fieldInput.derive`, once, keys sorted.
 *
 * Then, first in `beforeCommit`, the agreement check (step 6): a write of the
 * core key that did not carry the slot value agrees with the stored one, read
 * through `current` (on create, `project(null)`). Presence is asked per
 * Command; a module that is off derives and checks nothing (D-300.78).
 */

export interface FieldProjectionDeps {
  /** Whether a module is effectively present, asked per Command. */
  readonly isPresent: (moduleId: string) => boolean;
}

const has = (values: Readonly<Record<string, unknown>>, key: string): boolean => Object.prototype.hasOwnProperty.call(values, key);

/** The JSON comparison `changedKeys` uses; `undefined` reads as `null`, as a cleared value is stored. */
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/** `422 <mismatchCode>` at the core key: the module's own declared, translated refusal (D-300.74). */
function mismatch(projection: SealedProjection, entry: SlotProjectionEntry): HttpError {
  const of = `${projection.moduleId}.${entry.from}`;
  return new HttpError(422, projection.mismatchCode as ModuleErrorCode, `The value of '${entry.key}' must match the projection of ${of}.`, [
    { path: entry.key, issue: `The value must match the projection of ${of}.` },
  ]);
}

/** A slot value whose projection the action's writer cannot write (D-300.75). */
function notProjectedHere(issues: readonly { readonly moduleId: string; readonly from: string }[]): HttpError {
  const details = issues.map(({ moduleId, from }) => {
    const sentence = FIELD_SLOT_SENTENCES.notProjectedHere;
    const entry: FieldSlotInputInvalidDetail & { message: string } = { path: `extensions.${moduleId}.${from}`, issue: sentence, message: sentence };
    return localizableDetail(entry, { moduleId: FIELD_RULE_MESSAGES_MODULE, key: fieldSlotKey('notProjectedHere') });
  });
  return new HttpError(422, ERROR_CODES.FIELD_SLOT_INPUT_INVALID, FIELD_RULE_ERROR_MESSAGES.FIELD_SLOT_INPUT_INVALID, details);
}

/** The context `current` reads with: the hook context of the projecting module, read only. */
function readContext(ctx: FieldAgreementContext, moduleId: string): CommandHookContext<unknown> {
  const readOnly = (what: string) => (): never => {
    throw new Error(`[forms] a slot projection's current() of '${moduleId}' on '${ctx.action}' reads the stored value; it may not ${what}.`);
  };
  return {
    action: ctx.action,
    objectType: ctx.objectType,
    objectId: ctx.objectId,
    data: ctx.data,
    extension: ctx.extensions?.[moduleId],
    em: ctx.em,
    actor: ctx.actor,
    module: { id: moduleId },
    run: readOnly('run a Command'),
    noteAuditChanges: readOnly('note a change'),
  };
}

/** The projection step of one action, over its sealed projections, in (module id, hook id) order. */
export function fieldProjectionStepFor(action: string, projections: readonly SealedProjection[], deps: FieldProjectionDeps): FieldProjectionStep {
  return {
    derive(ctx: FieldProjectionStepContext): FieldProjectionRun | undefined {
      const present = projections.filter((projection) => deps.isPresent(projection.moduleId));
      if (present.length === 0) return undefined;

      // Steps 1 – 3: the slices, every module's, before any comparison (D-300.74's precedence).
      const carried = new Set<string>();
      const pending: { projection: SealedProjection; entry: SlotProjectionEntry; derived: unknown }[] = [];
      const unwritable: { moduleId: string; from: string }[] = [];
      for (const projection of present) {
        const raw = ctx.extensions?.[projection.moduleId];
        if (raw === undefined) continue;
        const parsed = projection.schema.safeParse(raw);
        if (!parsed.success) throw slotInputInvalid(projection.moduleId, parsed.error.issues);
        const slice = (parsed.data ?? {}) as Readonly<Record<string, unknown>>;
        for (const entry of projection.entries) {
          if (!has(slice, entry.from) || slice[entry.from] === undefined) continue;
          carried.add(`${projection.moduleId}\0${entry.from}`);
          const derived = entry.project(slice[entry.from] ?? null);
          if (derived === undefined) continue;
          if (projection.writer === undefined || !projection.writer.writes.includes(entry.key)) {
            unwritable.push({ moduleId: projection.moduleId, from: entry.from });
            continue;
          }
          pending.push({ projection, entry, derived });
        }
      }
      if (unwritable.length > 0) throw notProjectedHere(unwritable);

      // Step 4: a core value the caller sent agrees, or is refused.
      const values: Record<string, unknown> = {};
      const projected = new Map<string, string>();
      const derivedBy: { hook: string; key: string }[] = [];
      if (pending.length > 0) {
        const fieldInput = ctx.fieldInput;
        if (fieldInput === undefined) {
          const { projection } = pending[0]!;
          throw fieldInputMissing(action, hookLabel(projection.moduleId, projection.hookId));
        }
        const sent = fieldInput.sent();
        for (const { projection, entry, derived } of pending) {
          if (has(sent, entry.key)) {
            if (!same(sent[entry.key], derived)) throw mismatch(projection, entry);
            continue;
          }
          values[entry.key] = derived;
          projected.set(entry.key, `extensions.${projection.moduleId}.${entry.from}`);
          derivedBy.push({ hook: hookLabel(projection.moduleId, projection.hookId), key: entry.key });
        }
        // Step 5: once, keys sorted.
        const keys = Object.keys(values).sort();
        if (keys.length > 0) {
          try {
            fieldInput.derive(Object.fromEntries(keys.map((key) => [key, values[key]])));
          } catch (error) {
            throw Object.assign(fieldProjectionInvalid(action, derivedBy), { cause: error });
          }
        }
      }

      return {
        projected,
        // Step 6: the agreement check, first in `beforeCommit`.
        async agree(agreement: FieldAgreementContext): Promise<void> {
          for (const projection of present) {
            const writer = projection.writer;
            if (writer === undefined) continue;
            let written: { readonly after: Readonly<Record<string, unknown>>; readonly changed: ReadonlySet<string> } | undefined;
            for (const entry of projection.entries) {
              if (!writer.writes.includes(entry.key) || carried.has(`${projection.moduleId}\0${entry.from}`)) continue;
              if (written === undefined) {
                const view = writer.project(agreement.data) as FieldProjection;
                written = { after: view.after, changed: changedKeys(view, writer.mode) };
              }
              if (!written.changed.has(entry.key)) continue;
              const stored = writer.mode === 'create' ? null : ((await entry.current(readContext(agreement, projection.moduleId))) ?? null);
              const expected = entry.project(stored);
              if (expected === undefined) continue;
              if (!same(written.after[entry.key], expected)) throw mismatch(projection, entry);
            }
          }
        },
      };
    },
  };
}
