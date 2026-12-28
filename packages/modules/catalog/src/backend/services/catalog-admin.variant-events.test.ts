import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus, CommandOutcome } from '@endora-commerce/platform/commands';
import { Product } from '../entities/product.entity.js';
import { ProductVariant } from '../entities/product-variant.entity.js';
import { CatalogAdminService, type CatalogEventBus } from './catalog-admin.service.js';

/**
 * Issue #1987 — a variant write's `product.updated.v1` `['variants']` is the Command's own
 * event (`specs/186-aggregate-ports/contracts/catalog-product-command-port.md`, finding 5):
 * the bus buffers it and dispatches it after the commit, and a write that rolls back
 * announces nothing. The service itself emits nothing on the bus path.
 */

const PRODUCT_ID = '00000000-0000-4000-8000-0000000001a1';
const VARIANT_ID = '00000000-0000-4000-8000-0000000001b1';

interface Announced {
  eventName: string;
  payload: Record<string, unknown>;
}

function fakeEm(): EntityManager {
  const parent = { id: PRODUCT_ID, sku: 'PARENT', type: 'configurable', deletedAt: null };
  const variant = { id: VARIANT_ID, parentProductId: PRODUCT_ID, sku: 'PARENT-RED', variantAttributeValues: { color: 'red' }, stockLevel: 3 };
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity === Product) return where.id === PRODUCT_ID ? parent : null;
      if (entity === ProductVariant) return where.id === VARIANT_ID ? variant : null;
      return null;
    },
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }),
    persist: () => undefined,
    remove: () => undefined,
    flush: async () => undefined,
    transactional: async <T>(fn: (em: EntityManager) => Promise<T>) => fn(em as unknown as EntityManager),
  };
  return em as unknown as EntityManager;
}

/**
 * A Command Bus shaped like the real one where it matters here: `run`, then the
 * commit, then the buffered event — and on a failed commit, no event at all.
 */
function rig(options: { failCommit?: boolean } = {}) {
  const em = fakeEm();
  const commands: Array<{ command: Command<unknown>; outcome: CommandOutcome<unknown> }> = [];
  const dispatchedByBus: Announced[] = [];
  const emittedByService: Announced[] = [];
  const commandBus = {
    run: async <T>(command: Command<T>) => {
      const outcome = await command.run({
        em,
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
      });
      commands.push({ command: command as Command<unknown>, outcome });
      if (options.failCommit) throw new Error('commit failed');
      const evt = command.event?.(outcome.result);
      if (evt) dispatchedByBus.push({ eventName: evt.eventName, payload: evt.payload as unknown as Record<string, unknown> });
      return outcome.result;
    },
  } as unknown as CommandBus;
  const events = {
    emit: (eventName: string, payload: Record<string, unknown>) => emittedByService.push({ eventName, payload }),
  } as unknown as CatalogEventBus;
  const service = new CatalogAdminService(() => em, events, undefined, undefined, commandBus);
  return { service, commands, dispatchedByBus, emittedByService };
}

/** A bus-less service: the write runs on `transactional`, which may fail at commit. */
function busless(options: { failCommit?: boolean } = {}) {
  const em = fakeEm();
  const emitted: Announced[] = [];
  const outer = {
    ...(em as unknown as Record<string, unknown>),
    transactional: async <T>(fn: (em: EntityManager) => Promise<T>) => {
      const result = await fn(em);
      if (options.failCommit) throw new Error('commit failed');
      return result;
    },
  } as unknown as EntityManager;
  const events = {
    emit: (eventName: string, payload: Record<string, unknown>) => emitted.push({ eventName, payload }),
  } as unknown as CatalogEventBus;
  const service = new CatalogAdminService(() => outer, events);
  return { service, emitted };
}

const writes = {
  create: (s: CatalogAdminService) =>
    s.createVariant(PRODUCT_ID, { sku: 'PARENT-BLUE', variantAttributeValues: { color: 'blue' }, stockLevel: 2 }),
  update: (s: CatalogAdminService) => s.updateVariant(PRODUCT_ID, VARIANT_ID, { stockLevel: 7 }),
  delete: (s: CatalogAdminService) => s.deleteVariant(PRODUCT_ID, VARIANT_ID),
} as const;

const actions = { create: 'product_variant.create', update: 'product_variant.update', delete: 'product_variant.delete' } as const;

function expectVariantsAnnouncement(announced: Announced[]): void {
  expect(announced).toHaveLength(1);
  const [only] = announced;
  expect(only!.eventName).toBe('product.updated.v1');
  expect(Object.keys(only!.payload).sort()).toEqual(['changedFields', 'eventId', 'occurredAt', 'productId']);
  expect(only!.payload['productId']).toBe(PRODUCT_ID);
  expect(only!.payload['changedFields']).toEqual(['variants']);
  expect(typeof only!.payload['eventId']).toBe('string');
  expect(typeof only!.payload['occurredAt']).toBe('string');
}

describe('CatalogAdminService variant writes — product.updated.v1 is the Command’s event (#1987)', () => {
  for (const op of ['create', 'update', 'delete'] as const) {
    describe(op, () => {
      it('declares the announcement on the Command, and the service emits nothing itself', async () => {
        const { service, commands, dispatchedByBus, emittedByService } = rig();
        await writes[op](service);
        expect(commands.map((c) => c.command.action)).toEqual([actions[op]]);
        expectVariantsAnnouncement(dispatchedByBus);
        expect(emittedByService).toEqual([]);
      });

      it('announces nothing when the Command rolls back', async () => {
        const { service, dispatchedByBus, emittedByService } = rig({ failCommit: true });
        await expect(writes[op](service)).rejects.toThrow('commit failed');
        expect(dispatchedByBus).toEqual([]);
        expect(emittedByService).toEqual([]);
      });

      it('without a Command Bus, announces after the commit and not on a failed one', async () => {
        const committed = busless();
        await writes[op](committed.service);
        expectVariantsAnnouncement(committed.emitted);

        const failed = busless({ failCommit: true });
        await expect(writes[op](failed.service)).rejects.toThrow('commit failed');
        expect(failed.emitted).toEqual([]);
      });
    });
  }

  it('records the state each write leaves, with the same fields on both sides of an update', async () => {
    const { service, commands } = rig();
    await writes.create(service);
    await writes.update(service);
    await writes.delete(service);
    expect(commands.map(({ command, outcome }) => [command.action, command.objectType, outcome.before, outcome.after])).toEqual([
      ['product_variant.create', 'product_variant', null, { parentProductId: PRODUCT_ID, sku: 'PARENT-BLUE' }],
      [
        'product_variant.update',
        'product_variant',
        { sku: 'PARENT-RED', variantAttributeValues: { color: 'red' }, stockLevel: 3 },
        { sku: 'PARENT-RED', variantAttributeValues: { color: 'red' }, stockLevel: 7 },
      ],
      ['product_variant.delete', 'product_variant', { parentProductId: PRODUCT_ID, sku: 'PARENT-RED' }, null],
    ]);
  });
});
