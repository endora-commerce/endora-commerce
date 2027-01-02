import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type { OrderStatusInUseReference } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { LockMode } from '@mikro-orm/core';
import { OrderStatus } from '../entities/order-status.entity.js';
import { OrderStatusGraphService } from './order-status-graph-service.js';

/**
 * Issue #3976 — an order status a payment or delivery method moves orders to
 * is refused deletion (`409 ORDER_STATUS_IN_USE`, token `methods`), the
 * references named in `details`. The references come from the seam this module
 * owns (`orderStatusReferenceRegistry`), never from the two method modules.
 */

const PACKED = {
  code: 'packed',
  name: { en: 'Packed' },
  defaultName: 'Packed',
  isInitial: false,
  isTerminal: false,
  isSystem: false,
  weight: 30,
  color: 'neutral',
};

function rig(references: OrderStatusInUseReference[], orderCount = 0) {
  const removed: unknown[] = [];
  const statusReads: unknown[] = [];
  let flushed = false;
  const em = {
    findOne: async (entity: unknown, _where: unknown, options?: unknown) => {
      if (entity !== OrderStatus) return null;
      statusReads.push(options);
      return { ...PACKED };
    },
    count: async () => orderCount,
    find: async () => [],
    remove: (what: unknown) => {
      removed.push(what);
    },
    flush: async () => {
      flushed = true;
    },
  } as unknown as EntityManager;
  const asked: string[] = [];
  const service = new OrderStatusGraphService(() => em, undefined, {
    findReferences: async (code: string) => {
      asked.push(code);
      return references;
    },
  });
  return { service, removed, asked, statusReads, flushed: () => flushed };
}

/** The rig inside a Command, as the composition runs a delete. */
function rigInACommand() {
  const statusReads: unknown[] = [];
  const em = {
    findOne: async (entity: unknown, _where: unknown, options?: unknown) => {
      if (entity !== OrderStatus) return null;
      statusReads.push(options);
      return { ...PACKED };
    },
    count: async () => 0,
    find: async () => [],
    remove: () => {},
  } as unknown as EntityManager;
  const commandBus = {
    run: async (command: { run: (ctx: { em: EntityManager }) => Promise<{ result: unknown }> }) =>
      (await command.run({ em })).result,
  } as unknown as CommandBus;
  const service = new OrderStatusGraphService(() => em, commandBus, { findReferences: async () => [] });
  return { service, statusReads };
}

const TRANSFER_SUCCESS: OrderStatusInUseReference = {
  moduleId: 'payment_methods',
  recordType: 'payment_method',
  id: '00000000-0000-4000-8000-000000000001',
  code: 'transfer',
  name: { en: 'Bank transfer' },
  field: 'statusOnSuccess',
};
const TRANSFER_FAILURE: OrderStatusInUseReference = { ...TRANSFER_SUCCESS, field: 'statusOnFailure' };
const COURIER: OrderStatusInUseReference = {
  moduleId: 'delivery_methods',
  recordType: 'delivery_method',
  id: '00000000-0000-4000-8000-000000000002',
  code: 'courier',
  name: { en: 'Courier' },
  field: 'statusOnSuccess',
};

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

describe('OrderStatusGraphService.deleteStatus — method references (issue #3976)', () => {
  it('refuses a status a method moves orders to, naming every reference', async () => {
    const { service, removed, asked, flushed } = rig([TRANSFER_SUCCESS, TRANSFER_FAILURE, COURIER]);

    const error = await refusal(service.deleteStatus('packed'));

    expect(error.statusCode).toBe(409);
    expect(error.code).toBe('ORDER_STATUS_IN_USE');
    expect(error.details).toEqual({
      code: 'methods',
      statusCode: 'packed',
      methodCount: 2,
      methodCodes: 'transfer, courier',
      references: [TRANSFER_SUCCESS, TRANSFER_FAILURE, COURIER],
    });
    expect(asked).toEqual(['packed']);
    expect(removed).toEqual([]);
    expect(flushed()).toBe(false);
  });

  it('deletes a status no method names', async () => {
    const { service, removed, flushed } = rig([]);

    await service.deleteStatus('packed');

    expect(removed).toHaveLength(2);
    expect(flushed()).toBe(true);
  });

  it('answers the orders in the status first, without the methods token', async () => {
    const { service } = rig([COURIER], 2);

    const error = await refusal(service.deleteStatus('packed'));

    expect(error.code).toBe('ORDER_STATUS_IN_USE');
    expect(error.details).toEqual({ statusCode: 'packed', orderCount: 2 });
  });

  // Review point 1 — a delete and a placement at the same moment cannot both
  // win: the placement holds the status it writes until it commits, so the
  // delete takes the row before it counts the orders in it, and waits for it.
  it('takes the status row for the delete before it counts the orders in it', async () => {
    const { service, statusReads } = rigInACommand();

    await service.deleteStatus('packed');

    expect(statusReads).toEqual([{ lockMode: LockMode.PESSIMISTIC_WRITE }]);
  });
});
