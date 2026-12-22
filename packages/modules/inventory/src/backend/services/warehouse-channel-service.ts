import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { Warehouse } from '../entities/warehouse.entity.js';
import { WarehouseChannelAssignment } from '../entities/warehouse-channel-assignment.entity.js';
import { isUuidShape } from '@endora-commerce/contracts';
import {
  makeAssignWarehouseToChannelCommand,
  makeUnassignWarehouseFromChannelCommand,
  makeUpdateChannelAssignmentCommand,
} from '../commands/warehouse-channel.commands.js';

export interface ChannelWarehouseAssignmentDTO {
  id: string;
  warehouseId: string;
  warehouseName: string;
  warehouseCode: string;
  isDefault: boolean;
  sortOrder: number;
  assignedAt: string;
}

export interface AssignToChannelInput {
  warehouseId: string;
  isDefault?: boolean;
  sortOrder?: number;
}

export interface PatchAssignmentInput {
  isDefault?: boolean;
  sortOrder?: number;
}

/**
 * WarehouseChannelService (US3) — manages the m:n binding between
 * warehouses and sales channels with at most one `isDefault = true`
 * row per channel.
 *
 * Invariants:
 *   - Every active channel must have at least one warehouse (refuse
 *     `unassign` when this would leave the channel orphaned).
 *   - At most one assignment per channel carries `isDefault = true`
 *     (`setDefault` demotes the previous default in the same flush).
 *
 * Every write is a Command (issue #2474): `warehouse_channel.assign`,
 * `warehouse_channel.update` and `warehouse_channel.unassign`, each recording
 * its one audit entry on its own transaction.
 */
export class WarehouseChannelService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — the bus every assignment write runs on. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
  ) {}

  async listForChannel(channelId: string): Promise<ChannelWarehouseAssignmentDTO[]> {
    const em = this.emFactory();
    if (!isUuidShape(channelId)) return [];
    const rows = await em.find(WarehouseChannelAssignment, { salesChannelId: channelId }, {
      orderBy: { sortOrder: 'asc', createdAt: 'asc' },
    });
    if (rows.length === 0) return [];
    const warehouses = await em.find(Warehouse, { id: { $in: rows.map((r) => r.warehouseId) } });
    const byId = new Map(warehouses.map((w) => [w.id, w]));
    return rows.map((r) => ({
      id: r.id,
      warehouseId: r.warehouseId,
      warehouseName: byId.get(r.warehouseId)?.name ?? '',
      warehouseCode: byId.get(r.warehouseId)?.code ?? '',
      isDefault: r.isDefault,
      sortOrder: r.sortOrder,
      assignedAt: r.createdAt.toISOString(),
    }));
  }

  async listChannelsForWarehouse(warehouseId: string): Promise<Array<{
    salesChannelId: string;
    isDefault: boolean;
    sortOrder: number;
  }>> {
    const em = this.emFactory();
    const rows = await em.find(WarehouseChannelAssignment, { warehouseId });
    return rows.map((r) => ({
      salesChannelId: r.salesChannelId,
      isDefault: r.isDefault,
      sortOrder: r.sortOrder,
    }));
  }

  async assign(
    channelId: string,
    input: AssignToChannelInput,
  ): Promise<ChannelWarehouseAssignmentDTO> {
    const em = this.emFactory();
    if (!isUuidShape(input.warehouseId)) {
      throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
    }
    const warehouse = await em.findOne(Warehouse, { id: input.warehouseId });
    if (!warehouse) {
      throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
    }

    // Idempotent — an existing binding keeps its id, and the entry is about it.
    const existing = await em.findOne(WarehouseChannelAssignment, {
      salesChannelId: channelId,
      warehouseId: input.warehouseId,
    });
    const row = await this.commandBus.run(
      makeAssignWarehouseToChannelCommand(channelId, input, existing?.id ?? randomUUID()),
    );
    return this.toDTO(row, warehouse);
  }

  async patch(
    channelId: string,
    assignmentId: string,
    input: PatchAssignmentInput,
  ): Promise<ChannelWarehouseAssignmentDTO> {
    if (!isUuidShape(assignmentId) || !isUuidShape(channelId)) {
      throw new HttpError(404, 'CHANNEL_WAREHOUSE_NOT_FOUND', 'Assignment not found');
    }
    const row = await this.commandBus.run(makeUpdateChannelAssignmentCommand(channelId, assignmentId, input));
    const warehouse = await this.emFactory().findOne(Warehouse, { id: row.warehouseId });
    return this.toDTO(row, warehouse!);
  }

  async unassign(channelId: string, assignmentId: string): Promise<void> {
    if (!isUuidShape(assignmentId) || !isUuidShape(channelId)) {
      throw new HttpError(404, 'CHANNEL_WAREHOUSE_NOT_FOUND', 'Assignment not found');
    }
    await this.commandBus.run(makeUnassignWarehouseFromChannelCommand(channelId, assignmentId));
  }

  /**
   * Resolves the warehouses bound to a sales channel for the storefront
   * cumulative-on-hand readout (research §R7).
   */
  async resolveCandidateWarehouseIds(channelId: string): Promise<string[]> {
    const em = this.emFactory();
    const rows = await em.find(WarehouseChannelAssignment, { salesChannelId: channelId }, {
      orderBy: { isDefault: 'desc', sortOrder: 'asc', createdAt: 'asc' },
    });
    return rows.map((r) => r.warehouseId);
  }

  private toDTO(
    row: WarehouseChannelAssignment,
    warehouse: Warehouse,
  ): ChannelWarehouseAssignmentDTO {
    return {
      id: row.id,
      warehouseId: row.warehouseId,
      warehouseName: warehouse.name,
      warehouseCode: warehouse.code,
      isDefault: row.isDefault,
      sortOrder: row.sortOrder,
      assignedAt: row.createdAt.toISOString(),
    };
  }
}
