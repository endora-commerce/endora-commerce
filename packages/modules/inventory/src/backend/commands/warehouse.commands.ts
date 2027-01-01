import type { EntityManager } from '@mikro-orm/postgresql';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  DEFAULT_WAREHOUSE_CODE,
  Warehouse,
  type WarehouseAddress,
} from '../entities/warehouse.entity.js';
import { WarehouseChannelAssignment } from '../entities/warehouse-channel-assignment.entity.js';
import { StockLevel } from '../entities/stock-level.entity.js';

/**
 * The warehouse Commands (issue #2474, Constitution XIII). `POST
 * /api/v1/admin/warehouses` runs `warehouse.create`, `PATCH
 * /api/v1/admin/warehouses/:id` runs `warehouse.update` — or
 * `warehouse.deactivate` / `warehouse.reactivate` when the only change is the
 * active flag (feature 024) — and `DELETE /api/v1/admin/warehouses/:id` runs
 * `warehouse.delete`. The Command Bus records each write's one audit entry,
 * with the actor it derives from the request, in the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. A `Warehouse` is `@GlobalEntity`, so its entry may carry
 * values (`specs/conventions/audit-state.md` §5).
 */
export const WAREHOUSE_OBJECT_TYPE = 'warehouse';
export const WAREHOUSE_CREATE_ACTION = 'warehouse.create';
export const WAREHOUSE_UPDATE_ACTION = 'warehouse.update';
export const WAREHOUSE_DEACTIVATE_ACTION = 'warehouse.deactivate';
export const WAREHOUSE_REACTIVATE_ACTION = 'warehouse.reactivate';
export const WAREHOUSE_DELETE_ACTION = 'warehouse.delete';

export type WarehouseUpdateAction =
  | typeof WAREHOUSE_UPDATE_ACTION
  | typeof WAREHOUSE_DEACTIVATE_ACTION
  | typeof WAREHOUSE_REACTIVATE_ACTION;

export interface WarehouseContactValues {
  name?: string | null | undefined;
  email?: string | null | undefined;
  phone?: string | null | undefined;
}

/** A warehouse as `warehouse.create` writes it, its country already judged before the Command. */
export interface WarehouseCreateValues {
  name: string;
  code: string;
  active?: boolean | undefined;
  description?: string | null | undefined;
  address?: WarehouseAddress | null | undefined;
  contact?: WarehouseContactValues | null | undefined;
  defaultLowStockThreshold?: number | null | undefined;
}

/** A change `warehouse.update` applies; an absent member leaves the stored value. */
export interface WarehouseChange {
  name?: string | undefined;
  active?: boolean | undefined;
  description?: string | null | undefined;
  address?: WarehouseAddress | null | undefined;
  contact?: WarehouseContactValues | null | undefined;
  defaultLowStockThreshold?: number | null | undefined;
}

/** The fields a warehouse entry records, before and after. */
export function warehouseSnapshot(row: Warehouse): Record<string, unknown> {
  return {
    name: row.name,
    code: row.code,
    active: row.active,
    description: row.description ?? null,
  };
}

/**
 * Which action a change records (feature 024): a change of the active flag
 * alone is a deactivation or a reactivation, anything else an update.
 * `activeBefore` is the stored flag the change is applied to.
 */
export function warehouseUpdateAction(activeBefore: boolean, change: WarehouseChange): WarehouseUpdateAction {
  const pureActiveFlip =
    change.active !== undefined &&
    change.active !== activeBefore &&
    change.name === undefined &&
    change.description === undefined &&
    change.address === undefined &&
    change.contact === undefined;
  if (!pureActiveFlip) return WAREHOUSE_UPDATE_ACTION;
  return change.active ? WAREHOUSE_REACTIVATE_ACTION : WAREHOUSE_DEACTIVATE_ACTION;
}

function notFound(): HttpError {
  return new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
}

async function load(em: EntityManager, id: string): Promise<Warehouse> {
  const row = await em.findOne(Warehouse, { id });
  if (!row) throw notFound();
  return row;
}

/**
 * `warehouse.create` — writes a new warehouse; a code already in use is
 * refused `409 WAREHOUSE_CODE_TAKEN`, and the refusal rolls back.
 *
 * @param rowId the new warehouse's id, chosen before the Command runs so the
 *   entry is recorded against it.
 */
export function makeCreateWarehouseCommand(values: WarehouseCreateValues, rowId: string): Command<Warehouse> {
  return {
    action: WAREHOUSE_CREATE_ACTION,
    objectType: WAREHOUSE_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      const row = em.create(Warehouse, {
        id: rowId,
        name: values.name,
        code: values.code,
        active: values.active ?? true,
        description: values.description ?? null,
        address: values.address ?? null,
        contactName: values.contact?.name ?? null,
        contactEmail: values.contact?.email ?? null,
        contactPhone: values.contact?.phone ?? null,
        defaultLowStockThreshold: values.defaultLowStockThreshold ?? null,
      });
      try {
        await em.persist(row).flush();
      } catch (err) {
        if (err instanceof UniqueConstraintViolationException) {
          throw new HttpError(409, 'WAREHOUSE_CODE_TAKEN', 'Warehouse code already in use');
        }
        throw err;
      }
      return { result: row, before: null, after: warehouseSnapshot(row) };
    },
  };
}

/**
 * `warehouse.update` (or `warehouse.deactivate` / `warehouse.reactivate`, as
 * {@link warehouseUpdateAction} decides from the stored flag the caller read).
 * The country of a changed address is judged before the Command; inside, only
 * an unknown warehouse is refused, so a refusal writes and records nothing.
 */
export function makeUpdateWarehouseCommand(
  id: string,
  action: WarehouseUpdateAction,
  change: WarehouseChange,
): Command<Warehouse> {
  return {
    action,
    objectType: WAREHOUSE_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id);
      const before = warehouseSnapshot(row);
      if (change.name !== undefined) row.name = change.name;
      if (change.active !== undefined) row.active = change.active;
      if (change.description !== undefined) row.description = change.description;
      if (change.address !== undefined) row.address = change.address;
      if (change.contact !== undefined) {
        row.contactName = change.contact?.name ?? null;
        row.contactEmail = change.contact?.email ?? null;
        row.contactPhone = change.contact?.phone ?? null;
      }
      if (change.defaultLowStockThreshold !== undefined) {
        row.defaultLowStockThreshold = change.defaultLowStockThreshold;
      }
      await em.persist(row).flush();
      return { result: row, before, after: warehouseSnapshot(row) };
    },
  };
}

/**
 * `warehouse.delete` — removes a warehouse and the non-default channel
 * assignments still pointing at it, on one transaction. The seeded Default
 * warehouse, a warehouse that is some channel's default and a warehouse that
 * holds stock are refused (409), and an unknown one (404); a refusal writes and
 * records nothing.
 */
export function makeDeleteWarehouseCommand(id: string): Command<void> {
  return {
    action: WAREHOUSE_DELETE_ACTION,
    objectType: WAREHOUSE_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id);
      if (row.code === DEFAULT_WAREHOUSE_CODE) {
        throw new HttpError(409, 'WAREHOUSE_CANNOT_DELETE_DEFAULT', 'The Default warehouse cannot be deleted');
      }

      const defaultForChannels = await em.count(WarehouseChannelAssignment, {
        warehouseId: id,
        isDefault: true,
      });
      if (defaultForChannels > 0) {
        throw new HttpError(
          409,
          'WAREHOUSE_IS_DEFAULT_FOR_CHANNELS',
          `Warehouse is the default for ${defaultForChannels} sales channel(s); promote another warehouse first`,
        );
      }

      const stockRows = await em.count(StockLevel, { warehouseId: id });
      if (stockRows > 0) {
        throw new HttpError(
          409,
          'WAREHOUSE_HAS_STOCK',
          `Warehouse holds stock for ${stockRows} product line(s); move stock to another warehouse first`,
        );
      }

      const before = { code: row.code, name: row.name, active: row.active };
      // Drop any (non-default) channel assignments that still reference the
      // warehouse so the FK doesn't block the delete.
      await em.nativeDelete(WarehouseChannelAssignment, { warehouseId: id });
      await em.remove(row).flush();
      return { result: undefined, before, after: {} };
    },
  };
}
