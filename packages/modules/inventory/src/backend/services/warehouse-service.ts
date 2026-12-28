import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  DictionaryReferenceError,
  dispatchValidatorMode,
  type DictionaryValidator,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { Warehouse, type WarehouseAddress } from '../entities/warehouse.entity.js';
import {
  makeCreateWarehouseCommand,
  makeDeleteWarehouseCommand,
  makeUpdateWarehouseCommand,
  warehouseUpdateAction,
} from '../commands/warehouse.commands.js';
import type { VisibilityPredicate } from '@endora-commerce/contracts';
import { NO_PRODUCT_PREDICATE, clauseSql } from './admin-product-visibility.js';
import { countedRows } from './stock-scope.js';

export interface WarehouseContact {
  name?: string | null | undefined;
  email?: string | null | undefined;
  phone?: string | null | undefined;
}

export interface CreateWarehouseInput {
  name: string;
  code: string;
  active?: boolean;
  description?: string | null;
  address?: WarehouseAddress | null;
  contact?: WarehouseContact | null;
  defaultLowStockThreshold?: number | null;
}

export interface UpdateWarehouseInput {
  name?: string;
  active?: boolean;
  description?: string | null;
  address?: WarehouseAddress | null;
  contact?: WarehouseContact | null;
  defaultLowStockThreshold?: number | null;
}

export interface WarehouseTotals {
  products: number;
  onHand: number;
  isDefaultForChannelCount: number;
}

export interface WarehouseDTO {
  id: string;
  name: string;
  code: string;
  active: boolean;
  description: string | null;
  address: WarehouseAddress | null;
  contact: WarehouseContact | null;
  defaultLowStockThreshold: number | null;
  totals?: WarehouseTotals;
  createdAt: string;
  updatedAt: string;
}

/**
 * WarehouseService (US1) — admin-side CRUD + lifecycle for warehouses.
 *
 * The seeded `Default` warehouse is treated as a first-class row but
 * carries two extra invariants:
 *   - its `code` cannot change (callers can't supply it on update);
 *   - it cannot be deleted while it is the default for any channel.
 *
 * Stock-bearing warehouses (any row in `stock_levels` referencing the
 * warehouse) likewise refuse delete; admins must move stock first.
 *
 * Every write is a Command (issue #2474): `warehouse.create`,
 * `warehouse.update` / `warehouse.deactivate` / `warehouse.reactivate` and
 * `warehouse.delete`, each recording its one audit entry on its own
 * transaction. The country of an address is judged before the Command, so no
 * transaction is held open across another module's read.
 */
export class WarehouseService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — the bus every warehouse write runs on. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly dictionaryValidator?: DictionaryValidator,
  ) {}

  async list(options: {
    page?: number;
    pageSize?: number;
    activeOnly?: boolean;
    withTotals?: boolean;
    /**
     * Spec 202 (FR-083, checkpoint 1) — the caller's product predicate over
     * `"stock_levels"."product_id"`: the totals sum only the levels it lets through.
     */
    visible?: VisibilityPredicate;
  } = {}): Promise<{ items: WarehouseDTO[]; page: number; pageSize: number; total: number }> {
    const em = this.emFactory();
    const page = Math.max(0, options.page ?? 0);
    const pageSize = Math.min(Math.max(1, options.pageSize ?? 50), 200);
    const where: Record<string, unknown> = {};
    if (options.activeOnly) where['active'] = true;

    const [rows, total] = await em.findAndCount(Warehouse, where, {
      orderBy: { createdAt: 'asc', id: 'asc' },
      offset: page * pageSize,
      limit: pageSize,
    });

    let totalsByWarehouse = new Map<string, WarehouseTotals>();
    if (options.withTotals && rows.length > 0) {
      totalsByWarehouse = await this.collectTotals(em, rows.map((r) => r.id), options.visible ?? NO_PRODUCT_PREDICATE);
    }

    return {
      items: rows.map((r) => this.toDTO(r, totalsByWarehouse.get(r.id))),
      page,
      pageSize,
      total,
    };
  }

  async getById(id: string, options: { withTotals?: boolean; visible?: VisibilityPredicate } = {}): Promise<WarehouseDTO | null> {
    const em = this.emFactory();
    if (!isUuidShape(id)) return null;
    const row = await em.findOne(Warehouse, { id });
    if (!row) return null;
    if (!options.withTotals) return this.toDTO(row);
    const totals = await this.collectTotals(em, [row.id], options.visible ?? NO_PRODUCT_PREDICATE);
    return this.toDTO(row, totals.get(row.id));
  }

  async create(input: CreateWarehouseInput): Promise<WarehouseDTO> {
    if (input.address?.countryCode) {
      await this.validateCountry(input.address.countryCode, 'create-or-change');
    }
    const row = await this.commandBus.run(makeCreateWarehouseCommand(input, randomUUID()));
    return this.toDTO(row);
  }

  async update(id: string, input: UpdateWarehouseInput): Promise<WarehouseDTO> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
    const row = await em.findOne(Warehouse, { id });
    if (!row) throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');

    if (input.address?.countryCode) {
      await this.validateCountry(
        input.address.countryCode,
        dispatchValidatorMode(row.address?.countryCode, input.address.countryCode),
      );
    }
    // Feature 024 — a change of the active flag alone records a deactivation or
    // a reactivation; anything else a plain `warehouse.update`.
    const action = warehouseUpdateAction(row.active, input);
    const updated = await this.commandBus.run(makeUpdateWarehouseCommand(id, action, input));
    return this.toDTO(updated);
  }

  private async validateCountry(
    countryCode: string,
    mode: 'create-or-change' | 'unchanged',
  ): Promise<void> {
    if (!this.dictionaryValidator) return;
    try {
      await this.dictionaryValidator.validateCountryCode(countryCode, mode);
    } catch (err) {
      if (err instanceof DictionaryReferenceError) {
        throw new HttpError(
          409,
          err.code,
          err.code === 'DICTIONARY_ENTRY_INACTIVE'
            ? `Country code ${err.entryCode} is no longer available for warehouses.`
            : `Country code ${err.entryCode} is not recognised.`,
          [{ path: 'address.countryCode', issue: err.code }],
        );
      }
      throw err;
    }
  }

  async deactivate(id: string): Promise<WarehouseDTO> {
    return this.update(id, { active: false });
  }

  async reactivate(id: string): Promise<WarehouseDTO> {
    return this.update(id, { active: true });
  }

  async delete(id: string): Promise<void> {
    if (!isUuidShape(id)) throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');
    await this.commandBus.run(makeDeleteWarehouseCommand(id));
  }

  private async collectTotals(em: EntityManager, ids: string[], visible: VisibilityPredicate): Promise<Map<string, WarehouseTotals>> {
    if (ids.length === 0) return new Map();
    const only = clauseSql(visible, 'and');
    // `em.execute`, not `em.getKnex()`: a knex handle carries no transaction
    // context, so the totals shown next to a warehouse a caller has just
    // written inside a transaction would be read from before that write
    // (issue #207).
    const placeholders = ids.map(() => '?').join(', ');
    const [stockTotals, defaultCounts] = await Promise.all([
      em.execute(
        `select warehouse_id, count(distinct product_id) as products, coalesce(sum(on_hand) filter (where ${countedRows('stock_levels')}), 0) as on_hand
           from stock_levels
          where warehouse_id in (${placeholders})${only.sql}
          group by warehouse_id`,
        [...ids, ...only.params],
      ),
      em.execute(
        `select warehouse_id, count(*) as default_count
           from warehouse_channel_assignments
          where warehouse_id in (${placeholders}) and is_default = true
          group by warehouse_id`,
        [...ids],
      ),
    ]);
    const map = new Map<string, WarehouseTotals>();
    for (const id of ids) {
      map.set(id, { products: 0, onHand: 0, isDefaultForChannelCount: 0 });
    }
    for (const row of stockTotals as Array<{
      warehouse_id: string;
      products: string | number;
      on_hand: string | number | null;
    }>) {
      const t = map.get(row.warehouse_id);
      if (!t) continue;
      t.products = Number(row.products);
      t.onHand = Number(row.on_hand ?? 0);
    }
    for (const row of defaultCounts as Array<{
      warehouse_id: string;
      default_count: string | number;
    }>) {
      const t = map.get(row.warehouse_id);
      if (!t) continue;
      t.isDefaultForChannelCount = Number(row.default_count);
    }
    return map;
  }

  private toDTO(row: Warehouse, totals?: WarehouseTotals): WarehouseDTO {
    const contact: WarehouseContact | null =
      row.contactName || row.contactEmail || row.contactPhone
        ? {
            name: row.contactName ?? null,
            email: row.contactEmail ?? null,
            phone: row.contactPhone ?? null,
          }
        : null;
    return {
      id: row.id,
      name: row.name,
      code: row.code,
      active: row.active,
      description: row.description ?? null,
      address: row.address ?? null,
      contact,
      defaultLowStockThreshold: row.defaultLowStockThreshold ?? null,
      ...(totals ? { totals } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
