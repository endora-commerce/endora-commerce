import type { ChannelMemberEntityType } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CachedChannel } from '../sales-channels/sales-channels-cache.js';
import type {
  MembershipBatchResult,
  MembershipMutationOptions,
  MembershipMutationResult,
} from '../sales-channels/sales-channel-membership.service.js';
import type { MembershipAdmissionRefusal } from '../sales-channels/membership-admission.js';
import type { SalesChannel } from '../sales-channels/sales-channel.entity.js';

/**
 * Kernel port — sales-channel resolution and the membership/bridge accessors
 * (feature 072, D-32; Constitution XII).
 *
 * Channel resolution is a platform concern: 49 call sites read the resolved
 * channel, and the resolution order is a refusal contract, not a module
 * preference. The resolver, its cache and the bridge accessors move into the
 * kernel; `sales-channels.service.ts` (the admin CRUD surface, zero external
 * importers) and `routes.admin.ts` stay in the module.
 *
 * Resolution order and refusal behaviour are unchanged by this port: bound
 * API-key binding → `X-Sales-Channel` header → `?salesChannel=` (ignored on
 * `/api/v1/admin/*`) → host map → system default. An unknown or inactive channel
 * refuses and never falls back.
 */
export interface SalesChannelResolutionPort {
  /** Lookup by code; `null` when the code is unknown. */
  getByCode(code: string): Promise<CachedChannel | null>;

  /** Every channel, ordered by code. */
  listAll(): Promise<CachedChannel[]>;

  /** Lookup by id — a bound API key pins its channel by id, not code. */
  getById(id: string): Promise<CachedChannel | null>;

  /** Resolve a code to an *active* channel, distinguishing unknown from inactive. */
  resolveActive(
    code: string,
  ): Promise<
    | { ok: true; channel: CachedChannel }
    | { ok: false; error: 'unknown_sales_channel' | 'inactive_sales_channel'; code: string }
  >;

  /**
   * The system-default channel, used as the storefront/integration fallback.
   * Never `null` (D-48): exactly one row holds the flag on a booted deployment,
   * so a caller has nothing to branch on. Throws `NoSystemDefaultChannel` when
   * the registry has none, which means composition has not run the reconciler.
   */
  getSystemDefault(): Promise<CachedChannel>;

  /** Map a `Host` header onto a channel code via the env-configured host map. */
  resolveHost(host: string | undefined): string | null;
}

/**
 * The membership bridge tables (`sales_channel_<entity>`). Every module that
 * scopes its own rows to a channel goes through this rather than writing the
 * bridge table itself — the sanctioned bridge accessor of Constitution XII.
 *
 * A pair on a channel a membership governor governs is skipped
 * by default (listed in `skippedGovernedChannelIds`), refused with `409
 * CHANNEL_MEMBERSHIP_GOVERNED` when `onGoverned: 'refuse'`, and written only
 * with the governing module's `governorToken`. A caller that never passes
 * either option behaves as before on every ungoverned channel.
 *
 * The owner of an entity type may also refuse single entities: `catalog` refuses a product whose URL
 * key another product of the channel uses. Such an entity is left off and listed in
 * `admissionRefusals`, or the call is refused with `409` when `onAdmissionRefused: 'refuse'`. A
 * fallback onto the default channel and `replaceChannelsForEntity` are always refused, never skipped.
 */
export interface SalesChannelMembershipPort {
  /**
   * `changed: false` alone means the entity was a member already. A refused entity answers
   * `changed: false` **with** `admissionRefusals` (its code, message and details), an entity whose
   * channel a rule governs with `skippedGovernedChannelIds`.
   */
  addToChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    options?: MembershipMutationOptions,
  ): Promise<MembershipMutationResult>;

  removeFromChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityId: string,
    options?: MembershipMutationOptions,
  ): Promise<MembershipMutationResult>;

  /**
   * `addToChannel` for many entities of one type on one channel, set-based; per entity the
   * single call's outcome, audit row and event (spec 202 R-11). Additive: the single-entity
   * methods are unchanged. Ids are compared case-insensitively: lower-cased and deduplicated,
   * so `changedIds` holds each changed entity once, in lower case.
   *
   * **Atomicity contract** (both batch methods): the batch is all or nothing. With `options.em`
   * in an open transaction it enlists there — bridge rows and audit rows commit or roll back with
   * the caller's write, and the cache drops and events follow the enclosing EventBus scope.
   * Without one it opens its own transaction: a failure part-way leaves no bridge row and no audit
   * row, and the events are emitted only after that transaction committed.
   */
  addManyToChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
    options?: MembershipMutationOptions,
  ): Promise<MembershipBatchResult>;

  /**
   * `removeFromChannel` for many entities of one type on one channel, set-based; FR-008 decided
   * for every entity before any row is deleted, so a refused batch writes nothing. Ids are
   * normalised as in `addManyToChannel`, and the same atomicity contract holds.
   */
  removeManyFromChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
    options?: MembershipMutationOptions,
  ): Promise<MembershipBatchResult>;

  /** Bind an entity to the system-default channel when it belongs to none (FR-008). */
  bindToDefaultIfEmpty(
    entityType: ChannelMemberEntityType,
    entityId: string,
    options?: MembershipMutationOptions,
  ): Promise<MembershipMutationResult>;

  /**
   * Replace an entity's complete channel membership set atomically.
   * Complete-record integrations use this instead of composing add/remove.
   * Answers `previousChannelIds`, the set it replaced, read on the manager it
   * writes on.
   */
  replaceChannelsForEntity(
    entityType: ChannelMemberEntityType,
    entityId: string,
    channelIds: readonly [string, ...string[]],
    options?: MembershipMutationOptions,
  ): Promise<MembershipMutationResult>;

  /**
   * Remove every membership of an entity, leaving it bound to no channel.
   * Refused with `ENTITY_WOULD_HAVE_ZERO_CHANNELS` unless the owning module
   * registered the type's bridge with `emptyMeansEveryChannel` — the types for
   * which "no membership" means "not restricted to any channel" (delivery and
   * payment methods) rather than "published nowhere" (products).
   */
  clearChannelsForEntity(
    entityType: ChannelMemberEntityType,
    entityId: string,
    options?: MembershipMutationOptions,
  ): Promise<MembershipMutationResult>;

  /**
   * Whether `channelId` is governed for `entityType` and by which
   * rule (its label, user-authored text). `null` when not governed or the governing module is
   * absent. A governor that throws propagates: the caller refuses its write. Asked on `em` when
   * given, inside its transaction.
   */
  isGoverned(
    entityType: ChannelMemberEntityType,
    channelId: string,
    options?: { em?: EntityManager },
  ): Promise<{ ruleLabel: string } | null>;

  /**
   * Give the target every channel the source belongs to, one audited add per
   * membership (issue #185). `catalog`'s product duplication is the caller.
   *
   * A point-in-time copy of the source's committed memberships: it takes no
   * lock, so it reads as if it ran before any concurrent write to the source
   * (issue #2874).
   */
  copyMemberships(
    entityType: ChannelMemberEntityType,
    sourceEntityId: string,
    targetEntityId: string,
    options?: MembershipMutationOptions,
  ): Promise<{ copied: number; skippedGovernedChannelIds?: string[]; admissionRefusals?: MembershipAdmissionRefusal[] }>;

  /**
   * Why each of `entityIds` could not join `channelId`, for a caller that writes the pairs itself in
   * the same transaction. `em` must have one open. Empty when nothing stands in the way.
   */
  admissionRefusals(
    entityType: ChannelMemberEntityType,
    channelId: string,
    entityIds: readonly string[],
    options: { em: EntityManager; actorAdminUserId?: string | null; movedToDefault?: boolean },
  ): Promise<MembershipAdmissionRefusal[]>;

  /**
   * Narrow a known set of entity ids to those bound to `channelId`. The
   * intersection, not the enumeration — see the service's note on why this is
   * a separate method from {@link listEntityIdsForChannel}.
   */
  filterEntityIdsInChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
  ): Promise<string[]>;

  /**
   * The same membership set as a subquery — `select <entity id> from <bridge>
   * where sales_channel_id = ?` — for a caller to place inside its own
   * statement as `<its id column> in (…)`. For a listing that must be scoped
   * **before** its page is cut, which {@link filterEntityIdsInChannel} cannot
   * do: it narrows rows that were already fetched. Executes nothing; `?` in
   * `sql` binds `params` in order.
   */
  entityIdsInChannelSubquery(
    channelId: string,
    entityType: ChannelMemberEntityType,
  ): { sql: string; params: string[] };

  /**
   * Narrow a known set of entity ids to those **offered** in `channelId`, by
   * the convention the owning module registered for the type: bound to the
   * channel — and, for a type registered with `emptyMeansEveryChannel`, bound
   * to no channel at all. For every other type it is
   * {@link filterEntityIdsInChannel}.
   */
  filterEntityIdsAvailableInChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    entityIds: readonly string[],
  ): Promise<string[]>;

  /**
   * Channels an entity currently belongs to. `options.em` reads on the caller's manager, and so inside
   * its open transaction: what it has written there is seen, and no second connection is taken.
   */
  listChannelsForEntity(
    entityType: ChannelMemberEntityType,
    entityId: string,
    options?: { em?: EntityManager },
  ): Promise<SalesChannel[]>;

  /** Entity ids of `entityType` that currently belong to `channelId`. */
  listEntityIdsForChannel(
    channelId: string,
    entityType: ChannelMemberEntityType,
    page?: number,
    pageSize?: number,
  ): Promise<{ entityIds: string[]; total: number }>;
}

/** The channel resolved for the current scoped execution, or `null` outside HTTP. */
export type ResolvedChannel = CachedChannel;

/**
 * The outcome of the sales-channel access rule (`specs/154-sales-channel-access/`,
 * `contracts/channel-access-rule.md` §2).
 */
export type SalesChannelAccessDecision =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'SALES_CHANNEL_SIGN_IN_REQUIRED' | 'SALES_CHANNEL_NOT_PERMITTED';
    };

/**
 * Who the rule is asked about. Administrators and API keys are not evaluated
 * (owner decision D5), so they have no member here. An impersonated customer is
 * a customer: impersonation reproduces the customer's view.
 */
export type SalesChannelAccessActor =
  | { readonly kind: 'anonymous' }
  | {
      readonly kind: 'customer';
      /** Session-derived, never client-supplied. `''` when the account has none. */
      readonly organizationId: string;
      readonly impersonatorAdminUserId?: string | null;
    };

/**
 * Kernel port — the sales-channel access rule (feature 154). Registered by both
 * composition roots as `salesChannelAccessPort`, ungated, like
 * `salesChannelMembershipPort`; a consumer resolves it lazily and types on this.
 *
 * The rule itself runs in the channel resolver for every non-administrative
 * request. This port is for the paths that must decide it **before** a request
 * exists for the session in question — a sign-in, a second factor, a federated
 * callback — and for the storefront's access read, which reports the decision
 * instead of refusing.
 */
export interface SalesChannelAccessPort {
  /** The channel ids an Organization may use (cached). An empty set when it has none. */
  permittedChannelIds(organizationId: string): Promise<ReadonlySet<string>>;
  /**
   * The rule: an anonymous request only on a channel open to anonymous visitors;
   * a customer only on a channel assigned to its Organization.
   */
  decide(
    actor: SalesChannelAccessActor,
    channel: Pick<CachedChannel, 'id' | 'code' | 'anonymousAccess'>,
  ): Promise<SalesChannelAccessDecision>;
  /**
   * {@link decide} for a customer, throwing the 403 `SALES_CHANNEL_NOT_PERMITTED`
   * refusal (with `details.channelCode`) — for sign-in paths, which must refuse
   * before a session is created.
   */
  assertCustomerMayUse(organizationId: string | null, channelId: string): Promise<void>;
}
