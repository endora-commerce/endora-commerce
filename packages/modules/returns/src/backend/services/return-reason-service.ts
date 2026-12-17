import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { ReturnReasonDto } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { ReturnReason } from '../entities/return-reason.entity.js';

/**
 * ReturnReasonService — feature 046 (US7, FR-030).
 *
 * Manages the return/complaint reason list. The storefront form reads the active
 * reasons (optionally filtered by case kind) in `weight` order.
 *
 * Every write is a Command (issue #2474, Constitution XIII): `return_reason.create`,
 * `.update` and `.delete`, each recorded once by the Command Bus in the write's own
 * transaction. A reason is platform-global (`@GlobalEntity`); its label is not
 * recorded.
 */
export class ReturnReasonService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: Pick<CommandBus, 'run'>,
  ) {}

  /** All reasons (admin view), ordered by weight. */
  async listAll(): Promise<ReturnReasonDto[]> {
    const em = this.emFactory();
    const rows = await em.find(ReturnReason, {}, { orderBy: { weight: 'asc' } });
    return rows.map(toDto);
  }

  /** Active reasons for a case kind (storefront), ordered by weight. */
  async listActive(kind?: 'return' | 'complaint'): Promise<ReturnReasonDto[]> {
    const em = this.emFactory();
    const rows = await em.find(ReturnReason, { isActive: true }, { orderBy: { weight: 'asc' } });
    const applicable = kind
      ? rows.filter((r) => r.appliesTo === kind || r.appliesTo === 'both')
      : rows;
    return applicable.map(toDto);
  }

  async create(input: {
    label: Record<string, string>;
    appliesTo: 'return' | 'complaint' | 'both';
    isActive?: boolean | undefined;
    weight?: number | undefined;
  }): Promise<ReturnReasonDto> {
    // Built before the Command so its id is the audit entry's object.
    const row = Object.assign(new ReturnReason(), {
      label: input.label,
      appliesTo: input.appliesTo,
      isActive: input.isActive ?? true,
      weight: input.weight ?? 100,
    });
    return this.commandBus.run<ReturnReasonDto>({
      action: 'return_reason.create',
      objectType: OBJECT_TYPE,
      objectId: row.id,
      run: async ({ em }) => {
        await em.persist(row).flush();
        return { result: toDto(row), before: null, after: { appliesTo: row.appliesTo, isActive: row.isActive } };
      },
    });
  }

  async update(
    id: string,
    patch: {
      label?: Record<string, string> | undefined;
      appliesTo?: 'return' | 'complaint' | 'both' | undefined;
      isActive?: boolean | undefined;
      weight?: number | undefined;
    },
  ): Promise<ReturnReasonDto> {
    if (!isUuidShape(id)) throw notFound();
    return this.commandBus.run<ReturnReasonDto>({
      action: 'return_reason.update',
      objectType: OBJECT_TYPE,
      objectId: id,
      run: async ({ em }) => {
        const row = await em.findOne(ReturnReason, { id });
        if (!row) throw notFound();
        if (patch.label !== undefined) row.label = patch.label;
        if (patch.appliesTo !== undefined) row.appliesTo = patch.appliesTo;
        if (patch.isActive !== undefined) row.isActive = patch.isActive;
        if (patch.weight !== undefined) row.weight = patch.weight;
        await em.flush();
        return {
          result: toDto(row),
          before: null,
          after: { appliesTo: row.appliesTo, isActive: row.isActive, weight: row.weight },
        };
      },
    });
  }

  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) throw notFound();
    await this.commandBus.run<void>({
      action: 'return_reason.delete',
      objectType: OBJECT_TYPE,
      objectId: id,
      run: async ({ em }) => {
        const row = await em.findOne(ReturnReason, { id });
        if (!row) throw notFound();
        const before = { appliesTo: row.appliesTo };
        await em.remove(row).flush();
        return { result: undefined, before, after: null };
      },
    });
  }
}

const OBJECT_TYPE = 'return_reason';

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return reason not found.');
}

function toDto(r: ReturnReason): ReturnReasonDto {
  return { id: r.id, label: r.label, appliesTo: r.appliesTo, isActive: r.isActive, weight: r.weight };
}
