import type { EntityManager } from '@mikro-orm/postgresql';
import type { ChannelMemberEntityType, ErrorCode } from '@endora-commerce/contracts';

/**
 * Channel-membership admission checks (issue #3268).
 *
 * The owner of an entity type may know a reason why one entity cannot join a sales channel beside
 * those already there: `catalog` knows that a channel has one product per URL key. It contributes a
 * **check**, and `SalesChannelMembershipService`, the single mutator of every bridge
 * (Principle XII), asks it before it adds a (channel, entity) pair.
 *
 * It is not a governor (`./membership-governors.ts`): a governor decides about a channel and holds a
 * token that lets it write there. A check decides about each entity, and nobody passes it, the
 * governing module included.
 *
 * - **Where it runs.** On the mutation's own manager, always inside a transaction, so a lock it
 *   takes holds until the pair is committed. It gets the entities that would really join, never a
 *   member.
 * - **What a refusal does.** The entity is left off and reported (`admissionRefusals`), or the call
 *   is refused (`onAdmissionRefused: 'refuse'`). A check that throws refuses the mutation.
 * - **Presence.** Asked per mutation; the check of a module that is off refuses nothing.
 * - **Registration.** From a boot hook, one check per module, until {@link seal}.
 */

/** Why one entity cannot join. */
export interface MembershipAdmissionRefusal {
  readonly entityId: string;
  /** The entity's own name; absent when `actorAdminUserId` may not see the entity. */
  readonly entityName?: string;
  readonly code: ErrorCode;
  /** English text for a caller with no translation of `code`. */
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface MembershipAdmissionRequest {
  readonly entityType: ChannelMemberEntityType;
  readonly channelId: string;
  /** Lower-cased, each once, none of them a member of the channel. */
  readonly entityIds: readonly string[];
  /** The administrator who reads the refusals; `null` when no administrator does. */
  readonly actorAdminUserId: string | null;
  /** Set when the entities were not added by hand: they leave their last channel for the default one. */
  readonly movedToDefault?: boolean;
}

/** Entities that join several channels in one transaction. */
export interface MembershipAdmissionPreparation {
  readonly entityType: ChannelMemberEntityType;
  /** Lower-cased, each once, in ascending order. */
  readonly channelIds: readonly string[];
  readonly entityIds: readonly string[];
}

export interface ChannelMembershipAdmissionCheck {
  readonly moduleId: string;
  readonly entityTypes: readonly ChannelMemberEntityType[];
  /**
   * Called once ahead of `refusals` when one transaction adds entities to **several** channels, for a
   * check that takes locks: take those of every channel here, in the order the check always uses.
   * Channel by channel, two such calls could wait for each other.
   *
   * It may only take locks: it writes nothing and decides nothing. Refusals come from
   * {@link refusals}, which is asked for every channel afterwards. A check without locks leaves it out.
   */
  prepare?(em: EntityManager, preparation: MembershipAdmissionPreparation): Promise<void>;
  /** The entities that cannot join, at most one refusal each. */
  refusals(em: EntityManager, request: MembershipAdmissionRequest): Promise<readonly MembershipAdmissionRefusal[]>;
}

/** The contribution side, as a module resolves it (`salesChannelMembershipAdmissionChecks`). */
export interface ChannelMembershipAdmissionRegistryPort {
  register(check: ChannelMembershipAdmissionCheck): void;
}

export class ChannelMembershipAdmissionRegistry implements ChannelMembershipAdmissionRegistryPort {
  readonly #isPresent: (moduleId: string) => boolean;
  readonly #checks: ChannelMembershipAdmissionCheck[] = [];
  #sealed = false;

  constructor(options: { readonly isPresent?: (moduleId: string) => boolean } = {}) {
    this.#isPresent = options.isPresent ?? ((): boolean => true);
  }

  register(check: ChannelMembershipAdmissionCheck): void {
    if (this.#sealed) {
      throw new Error(
        `[sales-channels] the membership admission registry is sealed — module '${check.moduleId}' ` +
          'tried to register a check after boot. Register from a boot hook.',
      );
    }
    if (this.#checks.some((held) => held.moduleId === check.moduleId)) {
      throw new Error(`[sales-channels] module '${check.moduleId}' has already registered a membership admission check.`);
    }
    this.#checks.push(check);
  }

  /** What a composition root contributes: `register` alone, as for the governors. */
  registrationPort(): ChannelMembershipAdmissionRegistryPort {
    return Object.freeze({ register: (check: ChannelMembershipAdmissionCheck): void => this.register(check) });
  }

  /** Close registration. Called by the composition roots after the boot hooks ran. */
  seal(): void {
    this.#sealed = true;
  }

  /** Whether a present check declares `entityType`. */
  checksType(entityType: ChannelMemberEntityType): boolean {
    return this.#checks.some((check) => check.entityTypes.includes(entityType) && this.#isPresent(check.moduleId));
  }

  /** Let every present check take its locks ahead of {@link refusals} for more than one channel. */
  async prepare(em: EntityManager, entityType: ChannelMemberEntityType, channelIds: readonly string[], entityIds: readonly string[]): Promise<void> {
    const sorted = [...new Set(channelIds.map((id) => id.toLowerCase()))].sort();
    if (sorted.length < 2) return;
    const ids = [...new Set(entityIds.map((id) => id.toLowerCase()))];
    for (const check of this.#checks) {
      if (!check.entityTypes.includes(entityType) || !this.#isPresent(check.moduleId)) continue;
      await check.prepare?.(em, { entityType, channelIds: sorted, entityIds: ids });
    }
  }

  /** The refusals of every present check, the first one of each entity. */
  async refusals(em: EntityManager, request: MembershipAdmissionRequest): Promise<MembershipAdmissionRefusal[]> {
    const out = new Map<string, MembershipAdmissionRefusal>();
    for (const check of this.#checks) {
      if (!check.entityTypes.includes(request.entityType) || !this.#isPresent(check.moduleId)) continue;
      const entityIds = request.entityIds.filter((id) => !out.has(id));
      if (entityIds.length === 0) break;
      for (const refusal of await check.refusals(em, { ...request, entityIds })) {
        if (!out.has(refusal.entityId)) out.set(refusal.entityId, refusal);
      }
    }
    return [...out.values()];
  }
}
