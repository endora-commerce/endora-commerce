import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, SALES_CHANNEL_AUDIT_ACTIONS } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';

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
): Command<{ readonly channelCode: string; readonly rebindCount: number }> {
  return {
    action: SALES_CHANNEL_AUDIT_ACTIONS.LIFECYCLE_CHANGED,
    objectType: 'sales_channel',
    objectId: channelId,
    run: async ({ em }) => {
      const channel = await em.findOne(SalesChannel, { id: channelId });
      if (channel === null) throw notFound();
      if (channel.systemDefault) throw systemDefaultRefusal(channel.code, 'deleted');

      const orphans = await findOrphansForChannel(em, bridges, channel.id);
      if (orphans.length > 0 && !options.fallbackToDefault) {
        throw new HttpError(
          422,
          ERROR_CODES.ENTITY_WOULD_HAVE_ZERO_CHANNELS,
          `Deleting sales channel "${channel.code}" would orphan ${orphans.length} channel-scoped ` +
            `entity(ies). Pass fallbackToDefault=true to rebind them to the system default.`,
          orphans.slice(0, 10).map((o) => ({ path: o.entityType, issue: o.entityId })),
        );
      }
      if (orphans.length > 0) {
        const defaultId = await requireSystemDefaultId(em);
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
