import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  SALES_CHANNEL_AUDIT_ACTIONS,
  type ChannelMemberEntityType,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '../../http/error-envelope.js';
import type { AuditPort } from '../ports/audit.js';
import type { EventBus } from '../../events/bus.js';
import { SalesChannel } from './sales-channel.entity.js';
import type { SalesChannelAccessCacheInvalidation } from './sales-channel-access-cache.js';
import {
  channelBridges,
  type ChannelBridgeRegistration,
  type ChannelBridgeRegistry,
} from './channel-bridge-registry.js';
import type {
  ChannelMembershipGovernorRegistry,
  GovernorWriteToken,
} from './membership-governors.js';
import type { ChannelMembershipAdmissionRegistry, MembershipAdmissionRefusal } from './membership-admission.js';

/**
 * SalesChannelMembershipService — feature 005 / T016.
 *
 * Single mutator for every M:N bridge between Sales Channels and the
 * channel-scoped entity types (FR-009). Going through this service is
 * mandatory: `check:module-boundary`'s `sql` predicate resolves every
 * `sales_channel_*` table to its owner out of the DDL, so an owning module
 * reaching for a bridge table in raw SQL is a ledgered finding (D-87). Until
 * then this clause was credited to `no-unscoped-channel-query`, an ESLint rule
 * wired into no config that never looked at a bridge table.
 *
 * Responsibilities:
 *
 *   - {@link addToChannel} / {@link removeFromChannel} — idempotent
 *     mutations against the right bridge table.
 *   - The "at-least-one-channel" invariant (FR-008) — `removeFromChannel`
 *     refuses when it would leave an entity with zero channels, unless
 *     the caller passes `fallbackToDefault: true`, in which case the
 *     entity is re-bound to the system-default channel inside the
 *     same transaction.
 *   - {@link bindToDefaultIfEmpty} — wired into every owning module's
 *     create-path so entities created without explicit channels land
 *     in Default automatically (FR-011).
 *   - {@link listChannelsForEntity} / {@link listEntityIdsForChannel}
 *     — symmetric reads from either side of the relationship.
 *
 * Bridges are resolved through {@link ChannelBridgeRegistry}, which the
 * module owning each entity type contributes to at compose time (feature 120,
 * FR-015). This service used to hold the map itself, **total** over
 * `ChannelMemberEntityTypeSchema` — nine module-owned tables named from inside
 * the platform, which is D-52/D-53's prohibition expressed in a contract
 * instead of an import, and which meant a membership call for an entity type
 * whose module an instance never installed ran SQL against a relation that is
 * not there. A member nothing registered now refuses before the database is
 * touched (FR-017). The service uses `em.getConnection().execute()` (which
 * honours the EM's active transaction — knex's `getKnex()` would bypass it via
 * its own connection pool, breaking transactional integration tests).
 *
 * Every successful add / remove writes one audit row through
 * {@link AuditPort} and emits one EventBus event. Idempotent
 * no-ops (adding an existing membership / removing a missing one) are
 * NOT audited because they did not change state.
 *
 * **Governed channels** (`specs/202-product-visibility-rules/` research R-10): a module may
 * contribute a membership governor (`./membership-governors.ts`). Before a (channel, entity) pair
 * changes, the governor of that channel is asked on the mutation's own manager. A governed pair is
 * skipped by default and listed in `skippedGovernedChannelIds`, refused with
 * `CHANNEL_MEMBERSHIP_GOVERNED` when the caller passes `onGoverned: 'refuse'`, and applied only
 * with the governing module's write token. The at-least-one-channel floor (FR-008) is waived for a
 * product in exactly two cases: a token write, and a request that named a governed channel which
 * was skipped (`bindToDefaultIfEmpty` onto a governed default; `replaceChannelsForEntity` whose
 * desired set is only governed channels). A fallback onto a governed default is no fallback.
 *
 * **Admission checks** (issue #3268): the owner of an entity type may contribute a check
 * (`./membership-admission.ts`) that names the entities which cannot join a channel. For such a type
 * every write that adds a pair asks it, in the transaction that adds the pair. A refused entity is
 * left off and listed in `admissionRefusals`, or the call is refused with the check's own code when
 * the caller passes `onAdmissionRefused: 'refuse'`. An entity that stays on no channel because of a
 * refusal is the third case in which the floor (FR-008) is waived, and only where it had none before.
 */

export interface MembershipMutationOptions {
  /** When true, falling to zero channels triggers automatic rebind to Default instead of refusal. */
  fallbackToDefault?: boolean;
  /** Optional admin actor for the audit row. */
  actorAdminUserId?: string | null;
  /**
   * Run the bridge statements on this manager — and so inside its open
   * transaction — instead of a fresh fork (feature 154, research R-8). A caller
   * creating an Organization binds its channels in the creating transaction,
   * so "no Organization without a channel" holds by construction: a rolled-back
   * create leaves no bridge row, and a failed bind rolls the create back.
   *
   * When the manager has a transaction open, the writer **enlists** in it
   * (issue #1926, `specs/186-aggregate-ports/` research R-16.1):
   *
   * - each `sales_channel.membership.changed` entry is recorded on this manager
   *   through `AuditPort.recordWithin`, so it commits or rolls back with the
   *   caller's write — the caller's transaction flushes it;
   * - the access-cache drop is deferred through `EventBus.afterScope` until the
   *   enclosing EventBus scope has succeeded, and runs before that scope's
   *   events dispatch. A Command's scope encloses its commit; a caller that
   *   opens its own `transactional` outside a Command wraps it in
   *   `EventBus.run` to get the same guarantee, or the drop runs at once;
   * - the event is emitted as before, and is buffered by that scope.
   *
   * A manager with no transaction open runs each statement on its own, so the
   * writer behaves exactly as without one — except the batch writers
   * (`addManyToChannel`, `removeManyFromChannel`), which open their own
   * transaction on it so a batch is never left half-written.
   */
  em?: EntityManager;
  /**
   * What happens to a pair on a governed channel without the governing token:
   * `'skip'` (the default — automatic writers comply unchanged) or `'refuse'` (a manual write:
   * `409 CHANNEL_MEMBERSHIP_GOVERNED`, nothing written).
   */
  onGoverned?: 'skip' | 'refuse';
  /**
   * What happens to an entity an admission check refuses: `'skip'` (the default: it is left off and
   * listed in `admissionRefusals`) or `'refuse'` (a manual write of one entity: `409` with the check's
   * code, nothing written).
   */
  onAdmissionRefused?: 'skip' | 'refuse';
  /** The governing module's own write token (never anybody else's to hold — TM-10). */
  governorToken?: GovernorWriteToken;
  /**
   * Attribution recorded in the membership audit row (e.g. `website_rule:<id>`, FR-072). Honoured
   * only on a pair the token governs; ignored otherwise, so it cannot be forged (TM-10).
   */
  source?: string;
}

export interface MembershipMutationResult {
  /** True if the mutation actually changed state (false for idempotent no-ops). */
  changed: boolean;
  /** Set when the FR-008 fallback was applied. */
  fallbackAppliedToDefault?: boolean;
  /** Governed channels whose pair this mutation skipped (absent when none). */
  skippedGovernedChannelIds?: string[];
  /** The pairs an admission check left off (absent when none). */
  admissionRefusals?: MembershipAdmissionRefusal[];
  /**
   * The entity's channel ids before the mutation, sorted — the set
   * {@link SalesChannelMembershipService.replaceChannelsForEntity} replaced
   * (or found already in place), from its own read on the manager it writes
   * on, so inside the caller's transaction when it enlists. Lets a caller
   * record the previous set without a second read on another connection
   * (`specs/186-aggregate-ports/`, `organization.sales_channels.set`). Only
   * `replaceChannelsForEntity` sets it.
   */
  previousChannelIds?: string[];
}

/**
 * What {@link SalesChannelMembershipService.addManyToChannel} /
 * {@link SalesChannelMembershipService.removeManyFromChannel} did: per entity, exactly what the
 * single-entity call would have answered.
 */
export interface MembershipBatchResult {
  /** The entities whose membership changed (`changed: true`), in the order given, each once. */
  changedIds: string[];
  /** The entities of `changedIds` re-bound to the system default (the FR-008 fallback). */
  fallbackAppliedToDefaultIds?: string[];
  /** The governed channel this batch skipped (absent when none). */
  skippedGovernedChannelIds?: string[];
  /** The entities an admission check left off, each with its reason (absent when none). */
  admissionRefusals?: MembershipAdmissionRefusal[];
}

/** Rows per set-based statement of a batch mutation: two parameters a row, far below the 65 535 cap. */
const BATCH_STATEMENT_ROWS = 1_000;

/**
 * The ids of a batch mutation, lower-cased and deduplicated (first occurrence kept). Every bridge
 * id column is a uuid, which Postgres compares — and returns — in lower case, so `ABC…` and
 * `abc…` are one entity: counting them twice would audit and announce it twice.
 */
function normalizedIds(entityIds: readonly string[]): string[] {
  return [...new Set(entityIds.map((id) => id.toLowerCase()))];
}

function batchChunks<T>(values: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += BATCH_STATEMENT_ROWS) out.push(values.slice(i, i + BATCH_STATEMENT_ROWS));
  return out;
}

/** `?, ?, …` for an `in (…)` list — the bridge's id column keeps its own type, no cast. */
function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/** How one (channel, entity) pair is to be written. */
type PairDecision = 'apply' | 'token' | 'skip';

function withSkipped<T extends object>(result: T, skipped: readonly string[]): T & { skippedGovernedChannelIds?: string[] } {
  return skipped.length > 0 ? { ...result, skippedGovernedChannelIds: [...skipped] } : result;
}

export class SalesChannelMembershipService {
  /**
   * `bridges` defaults to the process-level registry the composition roots
   * contribute into, so every existing construction site keeps working
   * unchanged. Pass one explicitly to compose an isolated platform — or, in a
   * test, to drive the FR-017 refusal without a database in reach.
   */
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly eventBus: EventBus,
    private readonly auditLogService?: AuditPort,
    private readonly bridges: ChannelBridgeRegistry = channelBridges,
    /**
     * Feature 154 — the per-Organization permitted-channel cache the access
     * rule reads. Dropped as part of every committed change of an
     * Organization's channels, before the event is dispatched (D-93): at once
     * when the writer's own statements have committed, after the enclosing
     * scope when it enlisted in a caller's transaction (issue #1926). Optional
     * so a composition with no access rule — a unit test — keeps working.
     */
    private readonly accessCache?: SalesChannelAccessCacheInvalidation,
    /**
     * The governors composed for this platform. Optional so a composition with none —
     * a unit test, a bare harness — keeps today's behaviour exactly.
     */
    private readonly governors?: ChannelMembershipGovernorRegistry,
    /** The admission checks composed for this platform (issue #3268); optional as the governors are. */
    private readonly admission?: ChannelMembershipAdmissionRegistry,
  ) {}

  /**
   * Why each of `entityIds` could not join `channelId`: the read a caller asks before a write it does
   * not route through this mutator (the channel delete's orphan rebind). `em` must have a transaction
   * open; the check's locks hold until it ends. Empty when the type has no check.
   */
  async admissionRefusals(
    entityType: ChannelMemberEntityType,
    channelId: string,
    entityIds: readonly string[],
    options: { em: EntityManager; actorAdminUserId?: string | null; movedToDefault?: boolean },
  ): Promise<MembershipAdmissionRefusal[]> {
    if (!this.admission?.checksType(entityType)) return [];
    const bridge = this.bridges.require(entityType);
    const joining = new Set(normalizedIds(entityIds));
    for (const chunk of batchChunks([...joining])) {
      const members = await options.em
        .getConnection()
        .execute<Array<Record<string, unknown>>>(
          `select "${bridge.entityIdColumn}" from "${bridge.table}" ` +
            `where "sales_channel_id" = ? and "${bridge.entityIdColumn}" in (${placeholders(chunk.length)})`,
          [channelId, ...chunk],
          'all',
          options.em.getTransactionContext(),
        );
      for (const row of members) joining.delete(String(row[bridge.entityIdColumn]));
    }
    if (joining.size === 0) return [];
    return this.admission.refusals(options.em, {
      entityType,
      channelId,
      entityIds: [...joining],
      actorAdminUserId: options.actorAdminUserId ?? null,
      ...(options.movedToDefault ? { movedToDefault: true } : {}),
    });
  }

  private static admissionError(refusal: MembershipAdmissionRefusal): HttpError {
    return new HttpError(409, refusal.code, refusal.message, refusal.details);
  }

  /** {@link addManyToChannel} of one entity: how a single pair is added when its type has a check. */
  private async addChecked(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions,
  ): Promise<MembershipMutationResult> {
    const { changedIds, ...rest } = await this.addManyToChannel(channelId, entityType, [entityId], options);
    return { changed: changedIds.length > 0, ...rest };
  }

  /**
   * Whether a pair on `channelId` is written, skipped, or refused (throws). A governor that throws
   * propagates: the mutation is refused, never read as "not governed" (TM-10).
   */
  private async decide(
    em: EntityManager,
    entityType: ChannelMemberEntityType,
    channelId: string,
    options: MembershipMutationOptions,
  ): Promise<PairDecision> {
    if (!this.governors?.governsType(entityType)) return 'apply';
    const governed = await this.governors.governing(em, entityType, channelId);
    if (governed === null) return 'apply';
    if (this.governors.tokenModule(options.governorToken) === governed.moduleId) return 'token';
    if (options.onGoverned === 'refuse') {
      throw new HttpError(
        409,
        ERROR_CODES.CHANNEL_MEMBERSHIP_GOVERNED,
        `This sales channel's ${entityType} membership follows the rule "${governed.ruleLabel}"; ` +
          'it cannot be changed by hand.',
        // Scalar members, so the translated sentence names the rule (`{rule}`, FR-074): the
        // envelope fills placeholders from them. `rule` is user-authored text — text only.
        { channelId, rule: governed.ruleLabel },
      );
    }
    return 'skip';
  }

  /**
   * Whether `channelId` is governed for `entityType`, and by which rule: the read
   * a caller asks before a write it does not route through this mutator (the channel delete's
   * orphan rebind). `null` = not governed — no governor for the type, its module absent, or no
   * rule on the channel. A governor that throws propagates (TM-10); the caller refuses.
   */
  async isGoverned(
    entityType: ChannelMemberEntityType,
    channelId: string,
    options: { em?: EntityManager } = {},
  ): Promise<{ ruleLabel: string } | null> {
    if (!this.governors?.governsType(entityType)) return null;
    const governed = await this.governors.governing(options.em ?? this.emFactory(), entityType, channelId);
    return governed === null ? null : { ruleLabel: governed.ruleLabel };
  }

  /** The audit `source` of a pair: the caller's, only on a token write. */
  private static sourceOf(decision: PairDecision, options: MembershipMutationOptions): string | undefined {
    return decision === 'token' ? options.source : undefined;
  }

  /** The manager the statements of one mutation run on. */
  private emFor(options: MembershipMutationOptions): EntityManager {
    return options.em ?? this.emFactory();
  }

  /**
   * Drop the access cache for an Organization whose channels just changed. The
   * only bridge that takes part in the access rule is the Organization one
   * (FR-013/FR-014); every other type costs nothing here.
   */
  private async afterChannelsChanged(
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions,
  ): Promise<void> {
    if (entityType !== 'organization' || !this.accessCache) return;
    const accessCache = this.accessCache;
    const drop = async (): Promise<void> => {
      await accessCache.invalidateAfterWrite(entityId);
    };
    // Enlisted: the statements are not committed yet, and the cache contract is
    // "a write that has already committed" — so wait for the scope (#1926).
    if (this.enlists(options)) await this.eventBus.afterScope(drop);
    else await drop();
  }

  /**
   * True when the mutation runs inside the caller's open transaction, so its
   * audit entries and its cache drop have to follow that transaction's outcome
   * rather than the statements' (issue #1926).
   */
  private enlists(options: MembershipMutationOptions): options is MembershipMutationOptions & {
    em: EntityManager;
  } {
    return options.em !== undefined && options.em.isInTransaction();
  }

  /**
   * Add `entityId` to `channelId`'s member set for `entityType`. Idempotent —
   * adding an existing membership returns `{ changed: false }` without
   * touching the database.
   */
  async addToChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions = {},
  ): Promise<MembershipMutationResult> {
    const bridge = this.bridges.require(entityType);
    if (this.admission?.checksType(entityType)) return this.addChecked(channelId, entityType, entityId, options);
    const em = this.emFor(options);
    const decision = await this.decide(em, entityType, channelId, options);
    if (decision === 'skip') return { changed: false, skippedGovernedChannelIds: [channelId] };
    const changed = await this.insertPair(em, bridge, channelId, entityType, entityId, options, decision);
    return { changed };
  }

  /** One audited, announced insert of a pair; `false` when it was already there. */
  private async insertPair(
    em: EntityManager,
    bridge: ChannelBridgeRegistration,
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions,
    decision: PairDecision,
  ): Promise<boolean> {
    const inserted = await em
      .getConnection()
      .execute<Array<Record<string, unknown>>>(
        `insert into "${bridge.table}" ("sales_channel_id", "${bridge.entityIdColumn}") ` +
          `values (?, ?) ` +
          `on conflict ("sales_channel_id", "${bridge.entityIdColumn}") do nothing ` +
          `returning "${bridge.entityIdColumn}"`,
        [channelId, entityId],
        'all',
        em.getTransactionContext(),
      );

    if (inserted.length === 0) return false;

    await this.auditMembership(channelId, entityType, entityId, 'add', options, undefined, SalesChannelMembershipService.sourceOf(decision, options));
    await this.afterChannelsChanged(entityType, entityId, options);
    this.emitMembershipChanged(channelId, entityType, entityId, 'add');
    return true;
  }

  /**
   * Remove `entityId` from `channelId`'s member set for `entityType`. If the
   * removal would leave the entity with zero channel bindings:
   *   - when `fallbackToDefault = true`: re-bind to the system-default
   *     channel inside the same transaction; mark the result with
   *     `fallbackAppliedToDefault: true`.
   *   - otherwise: throw `ENTITY_WOULD_HAVE_ZERO_CHANNELS` (HTTP 422).
   *
   * Idempotent on the row itself: removing a missing membership returns
   * `{ changed: false }`.
   */
  async removeFromChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions = {},
  ): Promise<MembershipMutationResult> {
    const bridge = this.bridges.require(entityType);
    // A fallback joins the default channel, so a type with an admission check takes the batch's one
    // transaction: a refused join leaves the entity where it was.
    if (options.fallbackToDefault && this.admission?.checksType(entityType)) {
      const { changedIds, fallbackAppliedToDefaultIds, ...rest } = await this.removeManyFromChannel(channelId, entityType, [entityId], options);
      return { changed: changedIds.length > 0, ...(fallbackAppliedToDefaultIds ? { fallbackAppliedToDefault: true } : {}), ...rest };
    }
    const em = this.emFor(options);
    const decision = await this.decide(em, entityType, channelId, options);
    if (decision === 'skip') return { changed: false, skippedGovernedChannelIds: [channelId] };
    const source = SalesChannelMembershipService.sourceOf(decision, options);

    // Step 1: check existence so the no-op path is idempotent and so FR-008
    // can be evaluated BEFORE we delete anything.
    const existing = await em
      .getConnection()
      .execute<Array<Record<string, unknown>>>(
        `select 1 as present from "${bridge.table}" ` +
          `where "sales_channel_id" = ? and "${bridge.entityIdColumn}" = ? limit 1`,
        [channelId, entityId],
        'all',
        em.getTransactionContext(),
      );
    if (existing.length === 0) {
      return { changed: false };
    }

    // Step 2: count total memberships for the entity. If this is the last
    // one, FR-008 either refuses (default) or rebinds to Default (when the
    // caller opted in).
    const totalChannels = await this.countMembershipsForEntity(em, bridge, entityId);
    // The governing module's own write is exempt from the floor (R-10): a rule removes
    // a product from its only channel, and it stays on none until the rule admits it.
    const wouldOrphan = totalChannels === 1 && decision !== 'token';
    // A fallback onto a governed default is no fallback (R-10): the default's own rule decides.
    // The probe omits `onGoverned` on purpose: it must answer 'skip' rather than throw the caller's
    // 409, so a governed default becomes the 422 zero-channels refusal below.
    const defaultId = wouldOrphan && options.fallbackToDefault ? await this.requireSystemDefaultId(em) : null;
    const fallbackGoverned =
      defaultId !== null && (await this.decide(em, entityType, defaultId, options.governorToken !== undefined ? { governorToken: options.governorToken } : {})) === 'skip';

    if (wouldOrphan && (!options.fallbackToDefault || fallbackGoverned)) {
      throw new HttpError(
        422,
        ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
        `Removing this membership would leave the ${entityType} with zero sales channels. ` +
          `Pass fallbackToDefault=true to rebind it to the system default instead.`,
        [{ path: 'entityId', issue: entityId }],
      );
    }

    // Step 3: when we get here either the entity has another channel left or
    // the caller asked for the rebind. The actual DELETE is now safe.
    await em
      .getConnection()
      .execute(
        `delete from "${bridge.table}" ` +
          `where "sales_channel_id" = ? and "${bridge.entityIdColumn}" = ?`,
        [channelId, entityId],
        'run',
        em.getTransactionContext(),
      );

    if (!wouldOrphan) {
      await this.auditMembership(channelId, entityType, entityId, 'remove', options, undefined, source);
      await this.afterChannelsChanged(entityType, entityId, options);
      this.emitMembershipChanged(channelId, entityType, entityId, 'remove');
      return { changed: true };
    }

    // wouldOrphan && fallbackToDefault — rebind in the same transaction.
    await em
      .getConnection()
      .execute(
        `insert into "${bridge.table}" ("sales_channel_id", "${bridge.entityIdColumn}") ` +
          `values (?, ?) ` +
          `on conflict ("sales_channel_id", "${bridge.entityIdColumn}") do nothing`,
        [defaultId!, entityId],
        'run',
        em.getTransactionContext(),
      );

    await this.auditMembership(channelId, entityType, entityId, 'remove', options, true, source);
    await this.afterChannelsChanged(entityType, entityId, options);
    this.emitMembershipChanged(channelId, entityType, entityId, 'remove');
    // The default channel gained the entity: whoever follows that channel has to hear it too.
    this.emitMembershipChanged(defaultId!, entityType, entityId, 'add');
    return { changed: true, fallbackAppliedToDefault: true };
  }

  /**
   * {@link addToChannel} for many entities of one type on one channel, set-based
   * (`specs/202-product-visibility-rules/` R-11: a rule attach admits tens of thousands).
   *
   * Per entity the outcome is the single call's: the channel's governor is asked once (the
   * decision is the channel's, the same for every entity), a skip writes nothing and names the
   * channel, and every entity the insert actually added gets its own audit row, its own
   * access-cache drop and its own `sales_channels.membership_changed` event — in the order
   * given. Entities already members are not counted, audited or announced. Ids are compared
   * case-insensitively (every bridge id column is a uuid): they are lower-cased and duplicates
   * count once, so `changedIds` holds the lower-case form. The bridge rows go in statements of
   * {@link BATCH_STATEMENT_ROWS}.
   *
   * **Atomic either way.** Enlisted in the caller's open transaction (`options.em`), every
   * statement and audit row commits or rolls back with it, as for the single call. Otherwise the
   * batch opens its own transaction: the bridge rows and the audit rows commit together or not
   * at all, and the cache drops and events follow that commit — a failure part-way (a later
   * statement, an audit row) leaves nothing behind and announces nothing.
   */
  async addManyToChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
    options: MembershipMutationOptions = {},
  ): Promise<MembershipBatchResult> {
    const bridge = this.bridges.require(entityType);
    const ids = normalizedIds(entityIds);
    if (ids.length === 0) return { changedIds: [] };
    return this.atomicBatch(entityType, channelId, 'add', options, async (em, within) => {
      const decision = await this.decide(em, entityType, channelId, within);
      if (decision === 'skip') return { changedIds: [], skippedGovernedChannelIds: [channelId] };
      const refusals = await this.admissionRefusals(entityType, channelId, ids, within);
      if (refusals.length > 0 && within.onAdmissionRefused === 'refuse') throw SalesChannelMembershipService.admissionError(refusals[0]!);
      const refused = new Set(refusals.map((refusal) => refusal.entityId));
      const admitted = ids.filter((id) => !refused.has(id));

      const inserted = new Set<string>();
      for (const chunk of batchChunks(admitted)) {
        const rows = await em
          .getConnection()
          .execute<Array<Record<string, unknown>>>(
            `insert into "${bridge.table}" ("sales_channel_id", "${bridge.entityIdColumn}") ` +
              `values ${chunk.map(() => '(?, ?)').join(', ')} ` +
              `on conflict ("sales_channel_id", "${bridge.entityIdColumn}") do nothing ` +
              `returning "${bridge.entityIdColumn}"`,
            chunk.flatMap((id) => [channelId, id]),
            'all',
            em.getTransactionContext(),
          );
        for (const row of rows) inserted.add(String(row[bridge.entityIdColumn]));
      }
      const changedIds = ids.filter((id) => inserted.has(id));

      const source = SalesChannelMembershipService.sourceOf(decision, within);
      for (const id of changedIds) {
        await this.auditMembership(channelId, entityType, id, 'add', within, undefined, source);
      }
      return refusals.length > 0 ? { changedIds, admissionRefusals: refusals } : { changedIds };
    });
  }

  /**
   * {@link removeFromChannel} for many entities of one type on one channel, set-based.
   *
   * Per entity the outcome is the single call's: one governor decision for the channel; an
   * entity that is not a member is a no-op; the at-least-one-channel floor (FR-008) holds for
   * every entity this would leave on no channel — waived for the governing token, re-bound to
   * the system default with `fallbackToDefault` (unless that default is governed), refused with
   * `ENTITY_WOULD_HAVE_ZERO_CHANNELS` otherwise. A refusal is decided **before** any row is
   * deleted, so a refused batch writes nothing. Every removed entity gets its own audit row,
   * access-cache drop and event, in the order given. Ids are lower-cased and deduplicated as in
   * {@link addManyToChannel}, and the batch is atomic in the same way: in the caller's
   * transaction, or in its own with the drops and events after its commit.
   */
  async removeManyFromChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
    options: MembershipMutationOptions = {},
  ): Promise<MembershipBatchResult> {
    const bridge = this.bridges.require(entityType);
    const ids = normalizedIds(entityIds);
    if (ids.length === 0) return { changedIds: [] };
    let defaultId: string | null = null;
    return this.atomicBatch(entityType, channelId, 'remove', options, async (em, within) => {
      const decision = await this.decide(em, entityType, channelId, within);
      if (decision === 'skip') return { changedIds: [], skippedGovernedChannelIds: [channelId] };
      const source = SalesChannelMembershipService.sourceOf(decision, within);
      const column = bridge.entityIdColumn;
      const run = (sql: string, params: unknown[], method: 'all' | 'run' = 'all') =>
        em.getConnection().execute<Array<Record<string, unknown>>>(sql, params, method as 'all', em.getTransactionContext());

      // Step 1: which of them are members (the rest are idempotent no-ops).
      const present = new Set<string>();
      for (const chunk of batchChunks(ids)) {
        const rows = await run(
          `select "${column}" from "${bridge.table}" where "sales_channel_id" = ? and "${column}" in (${placeholders(chunk.length)})`,
          [channelId, ...chunk],
        );
        for (const row of rows) present.add(String(row[column]));
      }
      const existing = ids.filter((id) => present.has(id));
      if (existing.length === 0) return { changedIds: [] };

      // Step 2: FR-008 — the entities this removal would leave on no channel. The governing
      // module's own write is exempt (R-10), as in the single call.
      const orphans = new Set<string>();
      if (decision !== 'token') {
        for (const chunk of batchChunks(existing)) {
          const rows = await run(
            `select "${column}" as "id", count(*)::int as "n" from "${bridge.table}" where "${column}" in (${placeholders(chunk.length)}) group by "${column}"`,
            chunk,
          );
          for (const row of rows) if (Number(row['n']) === 1) orphans.add(String(row['id']));
        }
      }
      if (orphans.size > 0) {
        defaultId = within.fallbackToDefault ? await this.requireSystemDefaultId(em) : null;
        // A fallback onto a governed default is no fallback (R-10); the probe answers 'skip', never 409.
        const fallbackGoverned =
          defaultId !== null &&
          (await this.decide(em, entityType, defaultId, within.governorToken !== undefined ? { governorToken: within.governorToken } : {})) === 'skip';
        if (!within.fallbackToDefault || fallbackGoverned) {
          const first = existing.find((id) => orphans.has(id))!;
          throw new HttpError(
            422,
            ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
            `Removing this membership would leave the ${entityType} with zero sales channels. ` +
              `Pass fallbackToDefault=true to rebind it to the system default instead.`,
            [{ path: 'entityId', issue: first }],
          );
        }
        // Nobody can be left off here: an entity refused by the default channel would be on none.
        const [refusal] = await this.admissionRefusals(entityType, defaultId!, [...orphans], {
          em,
          actorAdminUserId: within.actorAdminUserId ?? null,
          movedToDefault: true,
        });
        if (refusal) throw SalesChannelMembershipService.admissionError(refusal);
      }

      // Step 3: the deletes, then the rebinds of the orphans.
      for (const chunk of batchChunks(existing)) {
        await run(`delete from "${bridge.table}" where "sales_channel_id" = ? and "${column}" in (${placeholders(chunk.length)})`, [channelId, ...chunk], 'run');
      }
      const rebound = existing.filter((id) => orphans.has(id));
      for (const chunk of batchChunks(rebound)) {
        await run(
          `insert into "${bridge.table}" ("sales_channel_id", "${column}") values ${chunk.map(() => '(?, ?)').join(', ')} ` +
            `on conflict ("sales_channel_id", "${column}") do nothing`,
          chunk.flatMap((id) => [defaultId!, id]),
          'run',
        );
      }

      for (const id of existing) {
        await this.auditMembership(channelId, entityType, id, 'remove', within, orphans.has(id) ? true : undefined, source);
      }
      return rebound.length > 0 ? { changedIds: existing, fallbackAppliedToDefaultIds: rebound } : { changedIds: existing };
    }, () => defaultId);
  }

  /**
   * The transaction of a batch mutation (spec 202 R-11). `work` writes the bridge rows and the
   * audit rows on the manager it is given, with options that enlist on it; the access-cache drop
   * and the event of every changed entity follow here, in order, once `work` has resolved. An entity
   * re-bound to the default channel (`fallbackChannel`) is announced there as well.
   *
   * - Enlisted in the caller's open transaction: `work` runs on it, and the drops and events go
   *   through the enclosing EventBus scope exactly as the single call's do (#1926).
   * - Otherwise: `work` runs in a transaction of its own (a savepoint when the manager the
   *   factory hands out already has one open), so a throw part-way rolls back every bridge row
   *   and audit row; the drops run and the events are emitted only after it committed.
   */
  private async atomicBatch(
    entityType: ChannelMemberEntityType,
    channelId: string,
    op: 'add' | 'remove',
    options: MembershipMutationOptions,
    work: (em: EntityManager, within: MembershipMutationOptions & { em: EntityManager }) => Promise<MembershipBatchResult>,
    fallbackChannel: () => string | null = () => null,
  ): Promise<MembershipBatchResult> {
    const result = this.enlists(options)
      ? await work(options.em, options)
      : await this.emFor(options).transactional((tx) => work(tx, { ...options, em: tx }));
    const rebound = new Set(result.fallbackAppliedToDefaultIds);
    const defaultId = fallbackChannel();
    for (const id of result.changedIds) {
      await this.afterChannelsChanged(entityType, id, options);
      this.emitMembershipChanged(channelId, entityType, id, op);
      if (defaultId !== null && rebound.has(id)) this.emitMembershipChanged(defaultId, entityType, id, 'add');
    }
    return result;
  }

  /**
   * If the entity has no memberships in any channel, bind it to the
   * system-default channel. Wired into every owning module's create
   * transaction (FR-011 / T027).
   */
  async bindToDefaultIfEmpty(
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions = {},
  ): Promise<MembershipMutationResult> {
    const bridge = this.bridges.require(entityType);
    const em = this.emFor(options);

    const remaining = await this.countMembershipsForEntity(em, bridge, entityId);
    if (remaining > 0) return { changed: false };

    const defaultId = await this.requireSystemDefaultId(em);
    if (this.admission?.checksType(entityType)) return this.addChecked(defaultId, entityType, entityId, options);
    // A governed default binds nothing: the entity stays on no channel
    // until the governing rule admits it.
    const decision = await this.decide(em, entityType, defaultId, options);
    if (decision === 'skip') return { changed: false, skippedGovernedChannelIds: [defaultId] };

    await em
      .getConnection()
      .execute(
        `insert into "${bridge.table}" ("sales_channel_id", "${bridge.entityIdColumn}") ` +
          `values (?, ?) ` +
          `on conflict ("sales_channel_id", "${bridge.entityIdColumn}") do nothing`,
        [defaultId, entityId],
        'run',
        em.getTransactionContext(),
      );

    // The actor when the caller has one: a create that falls back to Default is
    // still somebody's create, and its audit row should say whose.
    await this.auditMembership(defaultId, entityType, entityId, 'add', options, undefined, SalesChannelMembershipService.sourceOf(decision, options));
    await this.afterChannelsChanged(entityType, entityId, options);
    this.emitMembershipChanged(defaultId, entityType, entityId, 'add');
    return { changed: true };
  }

  /**
   * Give `targetEntityId` every channel `sourceEntityId` belongs to (issue #185).
   *
   * `catalog` duplicates a product and copies the source's whole channel
   * assortment. It did that with one `insert … select` against
   * `sales_channel_products` — Principle XII's accessor clause and Principle
   * XIII in a single statement, because the bridge was written directly and not
   * one of the memberships it created was audited.
   *
   * Implemented over {@link addToChannel} rather than as a set-based insert on
   * purpose: that is what makes each new membership carry its audit row and its
   * `sales_channel_membership_changed` event, which is the entire reason the
   * copy moved here. An assortment is tens of channels at the very most, so the
   * per-row round trip costs nothing worth the divergence.
   *
   * Memberships the target already holds are skipped by `addToChannel`'s own
   * idempotency and are not counted.
   */
  async copyMemberships(
    entityType: ChannelMemberEntityType,
    sourceEntityId: string,
    targetEntityId: string,
    options: MembershipMutationOptions = {},
  ): Promise<{ copied: number; skippedGovernedChannelIds?: string[]; admissionRefusals?: MembershipAdmissionRefusal[] }> {
    const bridge = this.bridges.require(entityType);
    const em = this.emFor(options);
    const rows = await em
      .getConnection()
      .execute<Array<{ sales_channel_id: string }>>(
        `select "sales_channel_id" from "${bridge.table}" where "${bridge.entityIdColumn}" = ? order by "sales_channel_id" asc`,
        [sourceEntityId],
        'all',
        em.getTransactionContext(),
      );

    // Every pair is decided before any is written, so a refusal leaves the target untouched.
    const decisions: Array<[string, PairDecision]> = [];
    for (const row of rows) {
      decisions.push([row.sales_channel_id, await this.decide(em, entityType, row.sales_channel_id, options)]);
    }
    let copied = 0;
    const skipped: string[] = [];
    const refusals: MembershipAdmissionRefusal[] = [];
    const checked = this.admission?.checksType(entityType) ?? false;
    // Outside a transaction each channel is added in one of its own, so nothing is held between them.
    if (checked && em.isInTransaction()) {
      await this.admission!.prepare(em, entityType, decisions.flatMap(([id, decision]) => (decision === 'skip' ? [] : [id])), [targetEntityId]);
    }
    for (const [channelId, decision] of decisions) {
      if (decision === 'skip') {
        skipped.push(channelId);
        continue;
      }
      if (checked) {
        const added = await this.addChecked(channelId, entityType, targetEntityId, options);
        if (added.changed) copied += 1;
        refusals.push(...(added.admissionRefusals ?? []));
        continue;
      }
      if (await this.insertPair(em, bridge, channelId, entityType, targetEntityId, options, decision)) copied += 1;
    }
    return withSkipped(refusals.length > 0 ? { copied, admissionRefusals: refusals } : { copied }, skipped);
  }

  /**
   * Replace an entity's complete channel membership set atomically.
   *
   * Complete-record integrations use this instead of composing add/remove:
   * product creation initially binds the system default, while the delivered
   * record names the exact channel that must remain. A delete-then-add sequence
   * through the public methods would either trip the zero-channel invariant or
   * retain the unrelated default.
   *
   * The set is replaced whole or not at all, so an admission check that refuses one of its channels
   * refuses the call, whatever `onAdmissionRefused` says.
   */
  async replaceChannelsForEntity(
    entityType: ChannelMemberEntityType,
    entityId: string,
    channelIds: readonly [string, ...string[]],
    options: MembershipMutationOptions = {},
  ): Promise<MembershipMutationResult> {
    const bridge = this.bridges.require(entityType);
    const desiredIds = [...new Set(channelIds)];
    const em = this.emFor(options);
    const existingRows = await em
      .getConnection()
      .execute<Array<{ sales_channel_id: string }>>(
        `select "sales_channel_id" from "${bridge.table}" ` +
          `where "${bridge.entityIdColumn}" = ? order by "sales_channel_id" asc`,
        [entityId],
        'all',
        em.getTransactionContext(),
      );
    const existingIds = existingRows.map((row) => row.sales_channel_id);
    // Sorted by the statement; copied so the caller cannot alter the diff below.
    const previousChannelIds = [...existingIds];
    const existingSet = new Set(existingIds);
    const desiredSet = new Set(desiredIds);

    // Every pair that would change is decided first: a governed one is kept as
    // it is (skip), refused, or follows the desired set with the governing token.
    const final = new Set(existingIds);
    const sources = new Map<string, string | undefined>();
    const skipped: string[] = [];
    for (const channelId of [...new Set([...existingIds, ...desiredIds])]) {
      const wanted = desiredSet.has(channelId);
      if (wanted === existingSet.has(channelId)) continue;
      const decision = await this.decide(em, entityType, channelId, options);
      if (decision === 'skip') {
        skipped.push(channelId);
        continue;
      }
      sources.set(channelId, SalesChannelMembershipService.sourceOf(decision, options));
      if (wanted) final.add(channelId);
      else final.delete(channelId);
    }
    const removed = existingIds.filter((id) => !final.has(id));
    const added = desiredIds.filter((id) => final.has(id) && !existingSet.has(id));
    if (removed.length === 0 && added.length === 0) return withSkipped({ changed: false, previousChannelIds }, skipped);

    await em.transactional(async (tx) => {
      await this.admission?.prepare(tx, entityType, added, [entityId]);
      for (const channelId of [...added].sort()) {
        const [refusal] = await this.admissionRefusals(entityType, channelId, [entityId], {
          em: tx,
          actorAdminUserId: options.actorAdminUserId ?? null,
        });
        if (refusal) throw SalesChannelMembershipService.admissionError(refusal);
      }
      for (const channelId of removed) {
        await tx
          .getConnection()
          .execute(
            `delete from "${bridge.table}" where "sales_channel_id" = ? and "${bridge.entityIdColumn}" = ?`,
            [channelId, entityId],
            'run',
            tx.getTransactionContext(),
          );
      }
      for (const channelId of added) {
        await tx
          .getConnection()
          .execute(
            `insert into "${bridge.table}" ("sales_channel_id", "${bridge.entityIdColumn}") ` +
              `values (?, ?)`,
            [channelId, entityId],
            'run',
            tx.getTransactionContext(),
          );
      }
    });

    // One drop for the whole replacement, after the statements and before any
    // of the events below — the set changed once, whatever the row count.
    await this.afterChannelsChanged(entityType, entityId, options);
    for (const channelId of removed) {
      await this.auditMembership(channelId, entityType, entityId, 'remove', options, undefined, sources.get(channelId));
      this.emitMembershipChanged(channelId, entityType, entityId, 'remove');
    }
    for (const channelId of added) {
      await this.auditMembership(channelId, entityType, entityId, 'add', options, undefined, sources.get(channelId));
      this.emitMembershipChanged(channelId, entityType, entityId, 'add');
    }

    return withSkipped({ changed: true, previousChannelIds }, skipped);
  }

  /**
   * Remove **every** channel membership of an entity, leaving it bound to none.
   *
   * The one mutation that deliberately ends below FR-008's at-least-one-channel
   * floor, and so the one that is refused unless the owning module declared, on
   * its bridge registration, that a row-less entity of this type means "every
   * channel" (`emptyMeansEveryChannel`). For such a type the empty set is a
   * state an operator chooses — "do not restrict this method" — and it has to be
   * reachable through the audited mutator rather than through SQL the owner
   * writes against its own table, which would leave no audit row and emit no
   * `sales_channels.membership_changed`.
   *
   * For every other type the refusal is the same `ENTITY_WOULD_HAVE_ZERO_CHANNELS`
   * {@link removeFromChannel} raises, because it is the same fact: a product
   * bound to no channel is published nowhere, and that is unpublishing, which
   * has its own route.
   *
   * One audit row and one event per membership removed, exactly as
   * {@link replaceChannelsForEntity} accounts for the rows it drops. An entity
   * already bound to nothing is a no-op and is not audited.
   */
  async clearChannelsForEntity(
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions = {},
  ): Promise<MembershipMutationResult> {
    const bridge = this.bridges.require(entityType);
    if (bridge.emptyMeansEveryChannel !== true) {
      throw new HttpError(
        422,
        ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
        `A ${entityType} must belong to at least one sales channel; its memberships cannot all ` +
          'be removed.',
        [{ path: 'entityId', issue: entityId }],
      );
    }
    const em = this.emFor(options);
    if (this.governors?.governsType(entityType)) return this.clearGoverned(em, bridge, entityType, entityId, options);
    const removed = await em
      .getConnection()
      .execute<Array<{ sales_channel_id: string }>>(
        `delete from "${bridge.table}" where "${bridge.entityIdColumn}" = ? ` +
          `returning "sales_channel_id"`,
        [entityId],
        'all',
        em.getTransactionContext(),
      );
    if (removed.length === 0) return { changed: false };
    await this.afterChannelsChanged(entityType, entityId, options);
    for (const row of removed) {
      await this.auditMembership(row.sales_channel_id, entityType, entityId, 'remove', options);
      this.emitMembershipChanged(row.sales_channel_id, entityType, entityId, 'remove');
    }
    return { changed: true };
  }

  /** {@link clearChannelsForEntity} for a type a governor declares: governed rows decided one by one. */
  private async clearGoverned(
    em: EntityManager,
    bridge: ChannelBridgeRegistration,
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: MembershipMutationOptions,
  ): Promise<MembershipMutationResult> {
    const rows = await em
      .getConnection()
      .execute<Array<{ sales_channel_id: string }>>(
        `select "sales_channel_id" from "${bridge.table}" where "${bridge.entityIdColumn}" = ?`,
        [entityId],
        'all',
        em.getTransactionContext(),
      );
    const removed: Array<[string, string | undefined]> = [];
    const skipped: string[] = [];
    for (const { sales_channel_id: channelId } of rows) {
      const decision = await this.decide(em, entityType, channelId, options);
      if (decision === 'skip') skipped.push(channelId);
      else removed.push([channelId, SalesChannelMembershipService.sourceOf(decision, options)]);
    }
    for (const [channelId] of removed) {
      await em
        .getConnection()
        .execute(
          `delete from "${bridge.table}" where "sales_channel_id" = ? and "${bridge.entityIdColumn}" = ?`,
          [channelId, entityId],
          'run',
          em.getTransactionContext(),
        );
    }
    if (removed.length === 0) return withSkipped({ changed: false }, skipped);
    await this.afterChannelsChanged(entityType, entityId, options);
    for (const [channelId, source] of removed) {
      await this.auditMembership(channelId, entityType, entityId, 'remove', options, undefined, source);
      this.emitMembershipChanged(channelId, entityType, entityId, 'remove');
    }
    return withSkipped({ changed: true }, skipped);
  }

  /**
   * Narrow a **known** set of entity ids to those bound to `channelId`
   * (issue #185).
   *
   * The read half of the same finding. Three `catalog` services asked
   * `select <entity>_id from sales_channel_<type> where sales_channel_id = ?
   * and <entity>_id in (…)` by hand, one per channel-scoped listing, and every
   * one of them fails closed to the empty set — which is the right behaviour
   * and the wrong place to spell it.
   *
   * Not {@link listEntityIdsForChannel}: that one enumerates a channel's whole
   * membership a page at a time, and a caller holding a page of ids wants the
   * intersection rather than the enumeration. Using it here would mean pulling
   * every product in the channel to filter twenty.
   */
  async filterEntityIdsInChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
  ): Promise<string[]> {
    if (entityIds.length === 0) return [];
    const bridge = this.bridges.require(entityType);
    const em = this.emFactory();
    const placeholders = entityIds.map(() => '?').join(',');
    const rows = await em
      .getConnection()
      .execute<Array<Record<string, string>>>(
        `select "${bridge.entityIdColumn}" from "${bridge.table}" ` +
          `where "sales_channel_id" = ? and "${bridge.entityIdColumn}" in (${placeholders})`,
        [channelId, ...entityIds],
        'all',
        em.getTransactionContext(),
      );
    return rows.map((row) => row[bridge.entityIdColumn]!);
  }

  /**
   * The membership set as a **subquery**: the ids of `entityType` bound to
   * `channelId`, for the caller to place inside its own statement as
   * `<its id column> in (…)` (issue #151).
   *
   * {@link filterEntityIdsInChannel} narrows a set of ids the caller already
   * holds, which is the right question for one row and the wrong one for a
   * page. A listing that fetches `limit` rows and *then* asks which of them the
   * channel carries has cut its page before scoping it: the page comes back
   * short or empty while still offering a next one, and `limit` is not the page
   * size anybody gets. The scope has to be part of the statement the page is
   * cut from, and this is how an owning module puts it there without naming
   * the bridge table itself — the accessor clause of Constitution XII, kept for
   * the one read the id-list accessor cannot serve.
   *
   * Not {@link listEntityIdsForChannel} either: enumerating a channel's whole
   * membership to bind it back as parameters is the same answer at the cost of
   * the catalogue's size, twice over the wire.
   *
   * Nothing is executed here and no `EntityManager` is reached: the subquery is
   * the caller's to run, inside its own statement and its own transaction. It
   * takes no text from the caller — the channel is bound, and the table and
   * column are the registered bridge's — so there is nothing in it a request
   * can shape.
   *
   * It fails closed the way every other read here does. An unregistered member
   * refuses before a statement exists, and a channel id that names nothing
   * selects no row.
   */
  entityIdsInChannelSubquery(
    channelId: string,
    entityType: ChannelMemberEntityType,
  ): { sql: string; params: string[] } {
    const bridge = this.bridges.require(entityType);
    return {
      sql:
        `select "${bridge.entityIdColumn}" from "${bridge.table}" ` +
        `where "sales_channel_id" = ?`,
      params: [channelId],
    };
  }

  /**
   * Narrow a known set of entity ids to those **offered** in `channelId`, by
   * the convention the owning module declared for the type.
   *
   * For a type whose bridge is registered without `emptyMeansEveryChannel` —
   * a product — this is {@link filterEntityIdsInChannel} exactly: bound to the
   * channel, or not offered. For a type registered with it — a delivery or a
   * payment method — a membership is a restriction, so the answer also holds
   * every id bound to **no** channel at all.
   *
   * The convention is read here, off the registration, and nowhere else: the
   * owning module's catalogue and its `isAvailableInChannel` both ask this one
   * question, so "bound to nothing means offered everywhere" has a single
   * statement and a module that stops declaring the flag stops getting that
   * answer.
   */
  async filterEntityIdsAvailableInChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
  ): Promise<string[]> {
    const ids = [...new Set(entityIds)];
    if (ids.length === 0) return [];
    const bridge = this.bridges.require(entityType);
    const bound = await this.filterEntityIdsInChannel(channelId, entityType, ids);
    if (bridge.emptyMeansEveryChannel !== true) return bound;

    const em = this.emFactory();
    const placeholders = ids.map(() => '?').join(',');
    const rows = await em
      .getConnection()
      .execute<Array<Record<string, string>>>(
        `select distinct "${bridge.entityIdColumn}" from "${bridge.table}" ` +
          `where "${bridge.entityIdColumn}" in (${placeholders})`,
        ids,
        'all',
        em.getTransactionContext(),
      );
    const boundSomewhere = new Set(rows.map((row) => row[bridge.entityIdColumn]!));
    const boundHere = new Set(bound);
    // Bound to this channel, or bound to none. Bound to other channels only:
    // restricted, and not to this one. The rows carry an id in one spelling, so
    // the ids asked for are compared in it; one in another form is offered nowhere.
    return ids.filter((asked) => {
      if (!isUuidShape(asked)) return false;
      const id = asked.toLowerCase();
      return boundHere.has(id) || !boundSomewhere.has(id);
    });
  }

  /**
   * The ids of the channels an entity currently belongs to — the read behind
   * the access cache (feature 154), which needs the ids and nothing else, so it
   * skips {@link listChannelsForEntity}'s second query for the channel rows.
   */
  async listChannelIdsForEntity(
    entityType: ChannelMemberEntityType,
    entityId: string,
  ): Promise<string[]> {
    const bridge = this.bridges.require(entityType);
    const em = this.emFactory();
    const rows = await em
      .getConnection()
      .execute<Array<{ sales_channel_id: string }>>(
        `select "sales_channel_id" from "${bridge.table}" where "${bridge.entityIdColumn}" = ?`,
        [entityId],
        'all',
        em.getTransactionContext(),
      );
    return rows.map((r) => r.sales_channel_id);
  }

  /** Channels an entity currently belongs to. */
  async listChannelsForEntity(
    entityType: ChannelMemberEntityType,
    entityId: string,
    options: { em?: EntityManager } = {},
  ): Promise<SalesChannel[]> {
    const bridge = this.bridges.require(entityType);
    const em = options.em ?? this.emFactory();
    const rows = await em
      .getConnection()
      .execute<Array<{ sales_channel_id: string }>>(
        `select "sales_channel_id" from "${bridge.table}" where "${bridge.entityIdColumn}" = ?`,
        [entityId],
        'all',
        em.getTransactionContext(),
      );
    const ids = rows.map((r) => r.sales_channel_id);
    if (ids.length === 0) return [];
    return em.find(SalesChannel, { id: { $in: ids } });
  }

  /** Entity ids of `entityType` that currently belong to `channelId`. */
  async listEntityIdsForChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    page = 0,
    pageSize = 100,
  ): Promise<{ entityIds: string[]; total: number }> {
    const bridge = this.bridges.require(entityType);
    const em = this.emFactory();

    const totalRows = await em
      .getConnection()
      .execute<Array<{ count: string }>>(
        `select count(*)::text as count from "${bridge.table}" where "sales_channel_id" = ?`,
        [channelId],
        'all',
        em.getTransactionContext(),
      );
    const total = Number(totalRows[0]?.count ?? '0');

    const rows = await em
      .getConnection()
      .execute<Array<Record<string, string>>>(
        `select "${bridge.entityIdColumn}" from "${bridge.table}" ` +
          `where "sales_channel_id" = ? order by "${bridge.entityIdColumn}" asc ` +
          `offset ? limit ?`,
        [channelId, page * pageSize, pageSize],
        'all',
        em.getTransactionContext(),
      );
    const entityIds = rows.map((r) => r[bridge.entityIdColumn]!);
    return { entityIds, total };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async countMembershipsForEntity(
    em: EntityManager,
    bridge: ChannelBridgeRegistration,
    entityId: string,
  ): Promise<number> {
    const rows = await em
      .getConnection()
      .execute<Array<{ count: string }>>(
        `select count(*)::text as count from "${bridge.table}" where "${bridge.entityIdColumn}" = ?`,
        [entityId],
        'all',
        em.getTransactionContext(),
      );
    return Number(rows[0]?.count ?? '0');
  }

  private async requireSystemDefaultId(em: EntityManager): Promise<string> {
    const rows = await em
      .getConnection()
      .execute<Array<{ id: string }>>(
        `select "id" from "sales_channels" where "system_default" = true limit 1`,
        [],
        'all',
        em.getTransactionContext(),
      );
    const id = rows[0]?.id;
    if (!id) {
      throw new HttpError(
        500,
        ERROR_CODES.INTERNAL,
        'No system-default sales channel found; cannot apply fallback.',
      );
    }
    return id;
  }

  private async auditMembership(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    op: 'add' | 'remove',
    options: MembershipMutationOptions,
    fallbackAppliedToDefault?: boolean,
    /** Only ever a token write's, see {@link sourceOf}. */
    source?: string,
  ): Promise<void> {
    if (!this.auditLogService) return;
    const entry = {
      actorAdminUserId: options.actorAdminUserId ?? null,
      action: SALES_CHANNEL_AUDIT_ACTIONS.MEMBERSHIP_CHANGED,
      objectType: 'sales_channel_membership',
      objectId: `${channelId}:${entityType}:${entityId}`,
      stateAfter: {
        channelId,
        entityType,
        entityId,
        op,
        ...(fallbackAppliedToDefault ? { fallbackAppliedToDefault: true } : {}),
        ...(source !== undefined ? { source } : {}),
      },
    };
    // Enlisted, the entry lives or dies with the caller's write (#1926); on its
    // own fork it would outlive a rollback and describe a change that never was.
    if (this.enlists(options)) this.auditLogService.recordWithin(options.em, entry);
    else await this.auditLogService.record(entry);
  }

  private emitMembershipChanged(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    op: 'add' | 'remove',
  ): void {
    this.eventBus.emit('sales_channels.membership_changed', {
      eventId: `sales_channels.membership_changed:${channelId}:${entityType}:${entityId}:${op}:${Date.now()}`,
      occurredAt: new Date().toISOString(),
      channelId,
      entityType,
      entityId,
      op,
    } as never);
  }
}
