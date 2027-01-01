import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, SALES_CHANNEL_AUDIT_ACTIONS, type ChannelMemberEntityType } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';

/**
 * A sales channel's lifecycle writes — deactivate, activate and delete — as
 * Commands (Principle XIII; issue #2474).
 *
 * They used to be audited by hand in `SalesChannelsService`: a flush, then a
 * separate `auditLogService.record`, which a failure between the two could
 * split. The delete was the worse case: its rebind of the entities the channel
 * would orphan, the removal and the row were three autocommitted steps, so a
 * failure after the rebind left the rebind in place. Through the Command Bus
 * the actor comes from the ambient TenantContext (fail closed — no context, no
 * write), and the orphan check, the rebind, the removal — whose membership rows
 * go with it by cascade — and the one audit row commit together or not at all.
 *
 * The row keeps its action, `sales_channel.lifecycle.changed`, and its state:
 * `stateBefore` null and `stateAfter` `{ action, channelCode }`, plus
 * `rebindCount` on a delete. A `SalesChannel` is `@GlobalEntity`, so the code
 * may be recorded (`specs/conventions/audit-state.md` §5). The rebound
 * memberships get no row of their own, as before: the count in the channel's
 * row is their record.
 *
 * **No `event` here, on purpose — D-93**, as in `identity.command.ts`: the
 * service drops the channel cache once `CommandBus.run` has committed and only
 * then emits `sales_channels.lifecycle_changed`.
 *
 * **Not `reversible`.** Like the identity and set-default Commands: no
 * operator-facing undo surface exists for a channel's lifecycle; the inverse of
 * a deactivation is an activation, and a delete is refused while anything is
 * attributed to the channel.
 *
 * What stays in the service, before the Command runs: the 404, the system
 * default refusals, the no-op answer for a channel already in the requested
 * state, and the attribution guard, which asks the modules that record
 * attributions. The 404, the system-default refusal and the no-op are made
 * again here, inside the transaction, because that is the answer still true at
 * the moment of the write.
 */

/** The `stateAfter.action` of a lifecycle row. */
export type SalesChannelLifecycleAction = 'deactivated' | 'activated' | 'deleted';

/**
 * The channel-bridge registry, narrowed to what the delete reads: which table
 * holds each channel-scoped entity type's memberships (feature 120, FR-015).
 */
export interface LifecycleBridgeRead {
  list(): ReadonlyArray<{
    readonly entityType: string;
    readonly table: string;
    readonly entityIdColumn: string;
  }>;
}

export interface SetSalesChannelActiveResult {
  readonly channel: SalesChannel;
  /** False when the channel was already in the requested state; nothing was written. */
  readonly changed: boolean;
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'The sales channel no longer exists.');
}

function systemDefaultRefusal(code: string, verb: 'deactivated' | 'deleted'): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.CANNOT_MODIFY_SYSTEM_DEFAULT,
    `Sales channel "${code}" is the system default and cannot be ${verb}.`,
  );
}

/** Deactivate (`active: false`) or activate (`active: true`) the channel `channelId`. */
export function makeSetSalesChannelActiveCommand(
  channelId: string,
  active: boolean,
): Command<SetSalesChannelActiveResult> {
  const action: SalesChannelLifecycleAction = active ? 'activated' : 'deactivated';
  return {
    action: SALES_CHANNEL_AUDIT_ACTIONS.LIFECYCLE_CHANGED,
    objectType: 'sales_channel',
    objectId: channelId,
    run: async ({ em }) => {
      const channel = await em.findOne(SalesChannel, { id: channelId });
      if (channel === null) throw notFound();
      if (!active && channel.systemDefault) throw systemDefaultRefusal(channel.code, 'deactivated');
      // Already in the requested state: a no-op success, and `skipAudit` keeps
      // "no write ⇒ no audit row" honest.
      if (channel.active === active) {
        return { result: { channel, changed: false }, skipAudit: true };
      }
      channel.active = active;
      // Legacy column preserved for one release (research R-12).
      channel.status = active ? 'active' : 'inactive';
      channel.version += 1;
      await em.flush();
      return {
        result: { channel, changed: true },
        before: null,
        after: { action, channelCode: channel.code },
      };
    },
  };
}

/**
 * Delete the channel `channelId`. Entities whose only membership is this
 * channel are refused (FR-007) unless `fallbackToDefault`, which rebinds them
 * to the system default first.
 */
export function makeDeleteSalesChannelCommand(
  channelId: string,
  options: { readonly fallbackToDefault: boolean },
  bridges: LifecycleBridgeRead,
  /**
   * Asked before the delete rebinds product orphans to the system default: a default whose product
   * membership a governor decides (the website rule) is no fallback. Absent — a composition with no
   * governors — nothing is governed.
   */
  membership?: Pick<SalesChannelMembershipPort, 'isGoverned' | 'admissionRefusals'>,
): Command<{ readonly channelCode: string; readonly rebindCount: number }> {
  return {
    action: SALES_CHANNEL_AUDIT_ACTIONS.LIFECYCLE_CHANGED,
    objectType: 'sales_channel',
    objectId: channelId,
    run: async ({ em, actor }) => {
      const channel = await em.findOne(SalesChannel, { id: channelId });
      if (channel === null) throw notFound();
      if (channel.systemDefault) throw systemDefaultRefusal(channel.code, 'deleted');

      const orphans = await findOrphansForChannel(em, bridges, channel.id);
      if (orphans.length > 0 && !options.fallbackToDefault) {
        throw new HttpError(
          422,
          ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
          // Never an id, and never a product count (FR-082): the orphans may include products the
          // caller's visibility scope hides. Other entity types keep their count.
          `Deleting sales channel "${channel.code}" would orphan channel-scoped entities. ` +
            `Pass fallbackToDefault=true to rebind them to the system default.`,
          orphanCounts(orphans),
        );
      }
      if (orphans.length > 0) {
        const defaultId = await requireSystemDefaultId(em);
        await refuseRebindOntoGovernedDefault(em, defaultId, orphans, membership);
        await refuseRebindOfRefusedOrphans(em, defaultId, orphans, actor.actorAdminUserId, membership);
        await rebindOrphansToDefault(em, defaultId, orphans);
      }

      const channelCode = channel.code;
      em.remove(channel);
      await em.flush();
      return {
        result: { channelCode, rebindCount: orphans.length },
        before: null,
        after: { action: 'deleted' satisfies SalesChannelLifecycleAction, channelCode, rebindCount: orphans.length },
      };
    },
  };
}

/**
 * Read through the kernel's own entity (feature 075, D-87), on the Command's
 * `em`, so the answer is the one inside the delete's transaction.
 */
async function requireSystemDefaultId(em: EntityManager): Promise<string> {
  const channel = await em.findOne(SalesChannel, { systemDefault: true });
  if (channel === null) {
    throw new HttpError(
      500,
      ERROR_CODES.INTERNAL,
      'No system-default sales channel found; cannot apply fallback.',
    );
  }
  return channel.id;
}

interface Orphan {
  readonly entityType: string;
  readonly entityId: string;
  readonly bridgeTable: string;
  readonly entityIdColumn: string;
}

/**
 * For every M:N bridge, find the entities whose ONLY channel membership is
 * `channelId`. Returned as (entityType, entityId) pairs so the delete can
 * either refuse with a sample list or rebind them to the default.
 */
async function findOrphansForChannel(
  em: EntityManager,
  bridges: LifecycleBridgeRead,
  channelId: string,
): Promise<Orphan[]> {
  const orphans: Orphan[] = [];
  for (const bridge of bridges.list()) {
    const rows = await em
      .getConnection()
      .execute<Array<{ entity_id: string }>>(
        `select b."${bridge.entityIdColumn}" as entity_id ` +
          `from "${bridge.table}" b ` +
          `where b."sales_channel_id" = ? ` +
          `and not exists ( ` +
          `  select 1 from "${bridge.table}" b2 ` +
          `  where b2."${bridge.entityIdColumn}" = b."${bridge.entityIdColumn}" ` +
          `    and b2."sales_channel_id" <> b."sales_channel_id" ` +
          `)`,
        [channelId],
        'all',
        em.getTransactionContext(),
      );
    for (const r of rows) {
      orphans.push({
        entityType: bridge.entityType,
        entityId: r.entity_id,
        bridgeTable: bridge.table,
        entityIdColumn: bridge.entityIdColumn,
      });
    }
  }
  return orphans;
}

async function rebindOrphansToDefault(
  em: EntityManager,
  defaultId: string,
  orphans: readonly Orphan[],
): Promise<void> {
  for (const o of orphans) {
    await em
      .getConnection()
      .execute(
        `insert into "${o.bridgeTable}" ("sales_channel_id", "${o.entityIdColumn}") ` +
          `values (?, ?) ` +
          `on conflict ("sales_channel_id", "${o.entityIdColumn}") do nothing`,
        [defaultId, o.entityId],
        'run',
        em.getTransactionContext(),
      );
  }
}

/**
 * A fallback onto a governed default is no fallback (FR-059, R-10): product orphans rebound there
 * would be admitted without the rule. Refused before any write, naming the rule (user-authored
 * text, rendered as text) — never a product id nor a count, since the orphans may include
 * products the caller cannot see (FR-082). Only the product bridge is ever governed; a governor
 * that throws propagates (TM-10), and a composition without the membership port fails closed.
 */
export async function refuseRebindOntoGovernedDefault(
  em: EntityManager,
  defaultId: string,
  orphans: ReadonlyArray<{ entityType: string }>,
  membership: Pick<SalesChannelMembershipPort, 'isGoverned'> | undefined,
): Promise<void> {
  if (!orphans.some((o) => o.entityType === 'product')) return;
  if (!membership) {
    throw new Error(
      '[sales_channels] the membership port is not composed, so whether the system default is ' +
        'governed cannot be asked; refusing to rebind product orphans onto it.',
    );
  }
  const governed = await membership.isGoverned('product', defaultId, { em });
  if (governed === null) return;
  throw new HttpError(
    422,
    ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
    `Deleting this sales channel would leave products on no sales channel: the system default's ` +
      `products follow the rule "${governed.ruleLabel}", so they cannot be moved there.`,
    // `code` picks the translated sentence; the scalars fill it (`{rule}`).
    { code: 'default_channel_governed', entityType: 'product', rule: governed.ruleLabel },
  );
}

/** The most refused entities one answer names; the rest are found by trying again. */
const REFUSED_ORPHANS_NAMED_MAX = 20;

/**
 * The orphans the default channel cannot take, because the owner of their type refuses them there
 * (a product whose URL key another product has; issue #3268). Refused before any write. The details
 * name each one with its reason, so the caller can put it right and delete again; `hasMore` tells of
 * refused ones that are not named, whether for the limit or because the caller may not see them
 * (FR-082) — never how many.
 */
export async function refuseRebindOfRefusedOrphans(
  em: EntityManager,
  defaultId: string,
  orphans: ReadonlyArray<{ entityType: string; entityId: string }>,
  actorAdminUserId: string | null,
  membership: Pick<SalesChannelMembershipPort, 'admissionRefusals'> | undefined,
): Promise<void> {
  if (!membership) return;
  const byType = new Map<string, string[]>();
  for (const o of orphans) byType.set(o.entityType, [...(byType.get(o.entityType) ?? []), o.entityId]);
  for (const [entityType, ids] of byType) {
    const refusals = await membership.admissionRefusals(entityType as ChannelMemberEntityType, defaultId, ids, { em, actorAdminUserId, movedToDefault: true });
    if (refusals.length === 0) continue;
    const named = refusals.filter((refusal) => refusal.entityName !== undefined).slice(0, REFUSED_ORPHANS_NAMED_MAX);
    throw new HttpError(
      422,
      ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
      'Deleting this sales channel would leave records on no sales channel: the system default does not accept them. ' +
        named.map((refusal) => `${refusal.entityName}: ${refusal.message}`).join(' '),
      { code: 'default_channel_refuses', entityType, refusals: named, hasMore: named.length < refusals.length },
    );
  }
}

/** Orphans per entity type: a count, except for products, which are only named (FR-082). */
function orphanCounts(orphans: ReadonlyArray<{ entityType: string }>): Array<{ path: string; issue: string }> {
  const counts = new Map<string, number>();
  for (const o of orphans) counts.set(o.entityType, (counts.get(o.entityType) ?? 0) + 1);
  return [...counts].map(([entityType, count]) => ({ path: entityType, issue: entityType === 'product' ? 'orphaned' : String(count) }));
}
