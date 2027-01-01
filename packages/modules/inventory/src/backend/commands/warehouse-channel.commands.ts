import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { WarehouseChannelAssignment } from '../entities/warehouse-channel-assignment.entity.js';

/**
 * The warehouse ↔ sales channel assignment Commands (issue #2474,
 * Constitution XIII). `POST /api/v1/admin/sales-channels/:channelId/warehouses`
 * runs `warehouse_channel.assign`, `PATCH …/warehouses/:assignmentId` runs
 * `warehouse_channel.update` and `DELETE …/warehouses/:assignmentId` runs
 * `warehouse_channel.unassign`. The Command Bus records each write's one audit
 * entry, with the actor and the request's network details it derives from the
 * request, in the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. A `WarehouseChannelAssignment` is `@GlobalEntity`, so
 * its entry may carry values (`specs/conventions/audit-state.md` §5).
 *
 * Making an assignment the channel's default demotes the previous default on
 * the same transaction. The entry is about the assignment the operator
 * changed; nothing is recorded about the demoted one, as before.
 */
export const WAREHOUSE_CHANNEL_OBJECT_TYPE = 'warehouse_channel_assignment';
export const WAREHOUSE_CHANNEL_ASSIGN_ACTION = 'warehouse_channel.assign';
export const WAREHOUSE_CHANNEL_UPDATE_ACTION = 'warehouse_channel.update';
export const WAREHOUSE_CHANNEL_UNASSIGN_ACTION = 'warehouse_channel.unassign';

export interface WarehouseChannelAssignValues {
  warehouseId: string;
  isDefault?: boolean | undefined;
  sortOrder?: number | undefined;
}

export interface WarehouseChannelChange {
  isDefault?: boolean | undefined;
  sortOrder?: number | undefined;
}

function notFound(): HttpError {
  return new HttpError(404, 'CHANNEL_WAREHOUSE_NOT_FOUND', 'Assignment not found');
}

/** The fields an assign or unassign entry records. */
function assignmentState(row: WarehouseChannelAssignment): Record<string, unknown> {
  return {
    warehouseId: row.warehouseId,
    salesChannelId: row.salesChannelId,
    isDefault: row.isDefault,
    sortOrder: row.sortOrder,
  };
}

async function load(em: EntityManager, channelId: string, assignmentId: string): Promise<WarehouseChannelAssignment> {
  const row = await em.findOne(WarehouseChannelAssignment, { id: assignmentId, salesChannelId: channelId });
  if (!row) throw notFound();
  return row;
}

/** Clears `isDefault` on the channel's other assignments, on the Command's `em`. */
async function demoteOtherDefaults(em: EntityManager, channelId: string, keepId: string): Promise<void> {
  const rows = await em.find(WarehouseChannelAssignment, {
    salesChannelId: channelId,
    isDefault: true,
    id: { $ne: keepId },
  });
  for (const r of rows) r.isDefault = false;
}

/**
 * `warehouse_channel.assign` — binds a warehouse to a channel, or updates the
 * existing binding's default flag and sort order (idempotent, keeps its id).
 * The warehouse is known to exist before the Command runs.
 *
 * @param rowId the assignment the entry is about: the existing binding's id
 *   when the caller found one, otherwise the id the new binding is written with.
 */
export function makeAssignWarehouseToChannelCommand(
  channelId: string,
  values: WarehouseChannelAssignValues,
  rowId: string,
): Command<WarehouseChannelAssignment> {
  return {
    action: WAREHOUSE_CHANNEL_ASSIGN_ACTION,
    objectType: WAREHOUSE_CHANNEL_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      let row = await em.findOne(WarehouseChannelAssignment, {
        salesChannelId: channelId,
        warehouseId: values.warehouseId,
      });
      if (row) {
        if (values.isDefault === true) {
          await demoteOtherDefaults(em, channelId, row.id);
          row.isDefault = true;
        }
        if (values.sortOrder !== undefined) row.sortOrder = values.sortOrder;
      } else {
        if (values.isDefault === true) await demoteOtherDefaults(em, channelId, rowId);
        row = em.create(WarehouseChannelAssignment, {
          id: rowId,
          warehouseId: values.warehouseId,
          salesChannelId: channelId,
          isDefault: values.isDefault ?? false,
          sortOrder: values.sortOrder ?? 0,
        });
        em.persist(row);
      }
      await em.flush();
      return { result: row, before: null, after: assignmentState(row) };
    },
  };
}

/**
 * `warehouse_channel.update` — promotes an assignment to the channel's default
 * or changes its sort order. Demoting the default is refused (409): a channel
 * keeps exactly one, so the operator promotes another first.
 */
export function makeUpdateChannelAssignmentCommand(
  channelId: string,
  assignmentId: string,
  change: WarehouseChannelChange,
): Command<WarehouseChannelAssignment> {
  return {
    action: WAREHOUSE_CHANNEL_UPDATE_ACTION,
    objectType: WAREHOUSE_CHANNEL_OBJECT_TYPE,
    objectId: assignmentId,
    run: async ({ em }) => {
      const row = await load(em, channelId, assignmentId);
      if (change.isDefault === true && !row.isDefault) {
        await demoteOtherDefaults(em, channelId, row.id);
        row.isDefault = true;
      } else if (change.isDefault === false && row.isDefault) {
        throw new HttpError(
          409,
          'CHANNEL_NO_WAREHOUSES',
          'Promote another warehouse to default before demoting this one',
        );
      }
      if (change.sortOrder !== undefined) row.sortOrder = change.sortOrder;
      await em.flush();
      return { result: row, before: null, after: { isDefault: row.isDefault, sortOrder: row.sortOrder } };
    },
  };
}

/**
 * `warehouse_channel.unassign` — unbinds a warehouse from a channel. The
 * channel's last warehouse and its default are refused (409): every channel
 * keeps at least one warehouse, and exactly one default.
 */
export function makeUnassignWarehouseFromChannelCommand(channelId: string, assignmentId: string): Command<void> {
  return {
    action: WAREHOUSE_CHANNEL_UNASSIGN_ACTION,
    objectType: WAREHOUSE_CHANNEL_OBJECT_TYPE,
    objectId: assignmentId,
    run: async ({ em }) => {
      const row = await load(em, channelId, assignmentId);
      const totalForChannel = await em.count(WarehouseChannelAssignment, { salesChannelId: channelId });
      if (totalForChannel <= 1) {
        throw new HttpError(
          409,
          'CHANNEL_NO_WAREHOUSES',
          'Channel must have at least one warehouse; assign another before unassigning this one',
        );
      }
      if (row.isDefault) {
        throw new HttpError(
          409,
          'CHANNEL_NO_WAREHOUSES',
          'Promote another warehouse to default before unassigning the current default',
        );
      }
      const before = assignmentState(row);
      await em.remove(row).flush();
      return { result: undefined, before, after: null };
    },
  };
}
