import type { EntityManager } from '@mikro-orm/postgresql';
import type { FieldSetDeclaration, HookableActionRef, OutboxData } from '@endora-commerce/contracts';
import type { PlatformLogger } from '../../kernel/logging.js';
import type { AdminPermissionChecker } from '../../kernel/ports/require-admin.js';
import type { Command, CommandActor } from '../command.js';

/**
 * The command-hook types (`specs/176-command-hooks-outbox/`
 * `contracts/command-hooks-api.md` §2, §3) — what a hook author writes against.
 */

/** What a `beforeCommit` hook receives. */
export interface CommandHookContext<TData> {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  /** The owner's declared hook data, typed by the ref. Reflects uncommitted state. */
  readonly data: TData;
  /** `extensions[<this hook's module id>]`, unvalidated: the hook validates it. */
  readonly extension: unknown;
  /** The Command's transaction, tenant-scoped. Write only your own tables on it. */
  readonly em: EntityManager;
  readonly actor: CommandActor;
  readonly module: { readonly id: string };
  /** Run a child Command on the same transaction; it records its own audit entry. */
  run<T>(child: Command<T>): Promise<T>;
  /**
   * The names (never the values) of the fields this hook wrote on its own
   * tables. They land in the owner's single audit entry as
   * `stateAfter.extensions.<moduleId>.changedFields`, sorted and deduplicated.
   */
  noteAuditChanges(fields: readonly string[]): void;
}

export type BeforeCommitHook<TData> = (ctx: CommandHookContext<TData>) => Promise<void> | void;

/**
 * What the platform's field-rule check is given (`specs/193-admin-form-extensions/`
 * FR-041, `contracts/field-rules.md` §5): the Command's identity, its hook data
 * and its actor. Read only — the check writes nothing, so it gets no `em`.
 */
export interface FieldRuleCheckContext {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly data: unknown;
  readonly actor: CommandActor;
  /**
   * The Command, or one it runs below, declared `buyerSelfService`
   * (D-300.10). The check honours it only for an actor with no acting admin
   * whose kind is `system` or `customer`.
   */
  readonly buyerSelfService: boolean;
  /**
   * Each core key a slot projection derived on this Command, to its slot's path
   * `extensions.<moduleId>.<key>` (issue #2080, D-300.74): a refusal on such a
   * key is reported there, with `projectedOnto`. Absent when nothing was derived.
   */
  readonly projected?: ReadonlyMap<string, string>;
}

/** Refuses by throwing; the bus does not catch, so the Command rolls back. */
export type FieldRuleCheck = (ctx: FieldRuleCheckContext) => Promise<void> | void;

/**
 * One entry of a slot projection, as `fieldSlotHook` stamps it on its entries
 * (`specs/193-admin-form-extensions/` issue #2080, `contracts/field-slots.md`
 * §4.1): the typed `FieldSlotProjection`, its value types erased.
 */
export interface SlotProjectionEntry {
  /** The core key replaced. */
  readonly key: string;
  /** The slot's own local key whose value projects. */
  readonly from: string;
  /** Pure: the slot value (`null` when cleared) → the core value; `undefined` is "no projection". */
  readonly project: (value: unknown) => unknown;
  /** The stored slot value, on the Command's `em` after `run`; `null` when none. */
  readonly current: (ctx: CommandHookContext<unknown>) => Promise<unknown>;
}

/** The slice schema, as far as the platform reads it: a parse, and a shape when it is an object. */
export interface SlotProjectionSchema {
  safeParse(value: unknown):
    | { readonly success: true; readonly data: unknown }
    | { readonly success: false; readonly error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] } };
}

/**
 * A slot module's projection onto core keys, declared on its `fieldSlotHook`
 * (issue #2080, D-300.72). One object per `fieldSlotHook` call, the same on each
 * entry it returns; the module id is stamped when the registry collects it.
 */
export interface SlotProjectionDeclaration {
  /** The `fieldSlotHook` id, before any per-action suffix. */
  readonly hookId: string;
  /** The actions of the hook's `on`. */
  readonly on: readonly string[];
  readonly schema: SlotProjectionSchema;
  /** The published field-set declaration the keys are of. */
  readonly fieldSet: FieldSetDeclaration;
  /** The slot module's own declared code for a disagreeing core value (D-300.74). */
  readonly mismatchCode: string;
  readonly entries: readonly SlotProjectionEntry[];
  /**
   * The writers of a projected key outside `on`, each with the reason the
   * deployment gives for leaving it unprojected (owner ruling D-300.80). The
   * seal refuses a projection while any such writer is missing; nothing is
   * refused at run time.
   */
  readonly unprojected?: readonly { readonly action: string; readonly reason: string }[];
}

/** A declaration with the module that registered it: what the sealed registry answers. */
export interface SlotProjectionRecord {
  readonly moduleId: string;
  readonly hookId: string;
  readonly projection: SlotProjectionDeclaration;
}

/** What the projection step reads of a Command before `capture` (D-300.73). */
export interface FieldProjectionStepContext {
  readonly action: string;
  readonly extensions: Readonly<Record<string, unknown>> | undefined;
  readonly fieldInput: Command['fieldInput'];
}

/** What the agreement check is given after `run`, first in `beforeCommit`. */
export interface FieldAgreementContext {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly data: unknown;
  readonly extensions: Readonly<Record<string, unknown>> | undefined;
  readonly em: EntityManager;
  readonly actor: CommandActor;
}

/** One Command's projection, once derived: the re-pathing map and the agreement check. */
export interface FieldProjectionRun {
  /** Each core key derived on this Command → its slot's path. */
  readonly projected: ReadonlyMap<string, string>;
  /** Refuses by throwing a write of a core key that disagrees with the stored slot value. */
  agree(ctx: FieldAgreementContext): Promise<void>;
}

/**
 * The projection step of one action (D-300.73). `derive` runs before
 * `capture`, refuses by throwing, and answers `undefined` when no projecting
 * module is present.
 */
export interface FieldProjectionStep {
  derive(ctx: FieldProjectionStepContext): FieldProjectionRun | undefined;
}

/**
 * Where the bus finds an action's projection step: the platform's form
 * registry, attached once per composition. `undefined` for an action no
 * projection names, the common case, which costs one map lookup.
 */
export interface FieldProjectionSource {
  fieldProjection(action: string): FieldProjectionStep | undefined;
}

/**
 * Where the bus finds the field-rule check of an action: the platform's form
 * registry, attached once per composition. `undefined` for an action no field
 * set lists as a writer, or whose field sets carry no rule — the common case,
 * which then costs one map lookup and changes nothing about the Command.
 */
export interface FieldRuleCheckSource {
  fieldRuleCheck(action: string): FieldRuleCheck | undefined;
  /**
   * The checker the check asks a `writePermission` of, which the bus hands
   * `fieldSlotHook` too (issue #2103): one answer for both halves.
   */
  readonly permissionChecker?: () => AdminPermissionChecker | undefined;
}

/**
 * What an `afterCommit` handler receives when the transactional outbox
 * delivers its row (176 P3, FR-032 – FR-034): after the owner's commit, at
 * least once, in a scope pinned to `organizationId` when the row has one.
 * Dedupe on `messageId`; re-read anything beyond `data` through the owner.
 */
export interface AfterCommitContext<TOutbox extends OutboxData> {
  /** `command_outbox.id` — the idempotency key. */
  readonly messageId: string;
  /** 1-based. */
  readonly attempt: number;
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly organizationId: string | null;
  readonly data: TOutbox;
  readonly causation: {
    /** Recorded at commit; not the context the handler runs in. */
    readonly actor: CommandActor;
    readonly requestId: string | null;
    /** ISO timestamp. */
    readonly committedAt: string;
  };
  readonly log: PlatformLogger;
}

export type AfterCommitHandler<TOutbox extends OutboxData> = (ctx: AfterCommitContext<TOutbox>) => Promise<void>;

type DataOf<R> = R extends HookableActionRef<infer D, OutboxData> ? D : never;
type OutboxOf<R> = R extends HookableActionRef<unknown, infer O> ? O : never;

/**
 * One registration a module hands `ctx.commandHooks`. `id` is kebab-case and
 * unique within the module; the module id is stamped by the context.
 */
// A ref's data types are inferred per entry; `any` is the bound that lets any ref through.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CommandHookEntry<R extends HookableActionRef<any, any> = HookableActionRef<any, any>> =
  | {
      readonly id: string;
      readonly on: R;
      readonly phase: 'beforeCommit';
      readonly handler: BeforeCommitHook<DataOf<R>>;
      /** Stamped by `fieldSlotHook` when it declares `projects` (issue #2080); never written by hand. */
      readonly slotProjection?: SlotProjectionDeclaration;
    }
  | {
      readonly id: string;
      readonly on: R;
      readonly phase: 'afterCommit';
      readonly handler: AfterCommitHandler<OutboxOf<R>>;
    };
