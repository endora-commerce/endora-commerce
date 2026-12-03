import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { WarehouseChannelAssignment } from '../entities/warehouse-channel-assignment.entity.js';
import { Warehouse, DEFAULT_WAREHOUSE_ID } from '../entities/warehouse.entity.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';

/**
 * WarehouseChannelReconciler — idempotent boot-time check that every
 * active sales channel has at least one warehouse assigned and that
 * exactly one of those assignments carries `isDefault = true`.
 *
 * Why a runtime reconciler: the inventory migration cannot know about
 * future channels because the DefaultChannelReconciler creates the
 * platform's first channel at boot time, AFTER migrations run. This
 * reconciler runs after every boot and catches up.
 */
export class WarehouseChannelReconciler {
  constructor(private readonly em: EntityManager) {}

  async run(): Promise<{ assignmentsCreated: number }> {
    // command-coverage-ignore: startup reconciler — backfills the default
    // warehouse↔channel assignment for channels missing one, an idempotent
    // system-invariant repair, not an operator-initiated audited write.
    // The kernel's own entity, not `select id from sales_channels` (feature 075,
    // D-87). `sales_channels` is the kernel's table since feature 072 moved the
    // resolution machinery there, and a module relating into the kernel by ORM
    // is the sanctioned access.
    //
    // Read through `this.em`, not through a knex handle and not through
    // `salesChannelResolutionPort` — both take their own pooled connection, so
    // the channel list would be read from outside any transaction the caller
    // holds open while the assignments below are written through `this.em` from
    // inside it (issue #207).
    const channels = await this.em.find(SalesChannel, {}, { fields: ['id'] });
    if (channels.length === 0) return { assignmentsCreated: 0 };

    const defaultWarehouse = await this.em.findOne(Warehouse, { id: DEFAULT_WAREHOUSE_ID });
    if (!defaultWarehouse) {
      // Migration 030 should have seeded this — bail rather than silently
      // creating a row with a dangling foreign key.
      return { assignmentsCreated: 0 };
    }

    let created = 0;
    for (const channel of channels) {
      const existing = await this.em.find(WarehouseChannelAssignment, {
        salesChannelId: channel.id,
      });
      if (existing.length === 0) {
        // Issue #2130 — the API and the worker both run this at boot, and on a
        // fresh database both find the default channel the kernel has just
        // created unassigned. `on conflict do nothing` makes the insert
        // idempotent, and `returning` says whether this process made it. It
        // names no conflict target on purpose: the row meets two unique
        // indexes, `wca_unique_pair` and `wca_one_default_per_channel`, and
        // while two identical inserts race, a target naming only one would
        // still let the other raise.
        const inserted = (await this.em.execute(
          `insert into "warehouse_channel_assignments"
             ("id","warehouse_id","sales_channel_id","is_default","sort_order","created_at")
           values (?, ?, ?, true, 0, now())
           on conflict do nothing
           returning "id"`,
          [randomUUID(), DEFAULT_WAREHOUSE_ID, channel.id],
        )) as Array<{ id: string }>;
        created += inserted.length;
      } else if (!existing.some((a) => a.isDefault)) {
        // Channel has assignments but no default — promote the first one.
        existing[0]!.isDefault = true;
        await this.em.flush();
      }
    }
    return { assignmentsCreated: created };
  }
}
