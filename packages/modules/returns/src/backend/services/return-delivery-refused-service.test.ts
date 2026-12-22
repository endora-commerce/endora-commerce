import { describe, expect, it } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import { ReturnDeliveryRefusedService } from './return-delivery-refused-service.js';

/**
 * Issue #2787 (PR 2) — the operator marks a return case *Parcel refused —
 * never delivered* before it is settled. One Command,
 * `return_case.delivery_refused.set`, whose audit entry records the flag before
 * and after and nothing else (a boolean, `audit-state.md` list 1). The mark is
 * what the settlement and the first VAT invoice are judged by, so it is frozen
 * once the case is settled, and a closed case or a complaint never takes it.
 */
const ID = '00000000-0000-4000-8000-000000002787';

function harness(rc: Record<string, unknown> | null, terminal = false, withheld: string[] = []) {
  const outcomes: Array<{ action: string; objectId: unknown; before?: unknown; after?: unknown; skipAudit?: boolean }> = [];
  let flushed = 0;
  const service = new ReturnDeliveryRefusedService({
    commandBus: {
      run: async <T,>(command: Command<T>): Promise<T> => {
        const em = {
          findOne: async () => rc,
          flush: async () => {
            flushed += 1;
          },
        };
        const outcome = await command.run({ em, actor: { kind: 'admin', actorAdminUserId: 'admin-1' } } as never);
        outcomes.push({ action: command.action, objectId: command.objectId, ...outcome });
        return outcome.result;
      },
    },
    graphService: { loadGraph: async () => ({ isTerminal: () => terminal }) as never },
    withheldItemIds: async () => withheld,
  });
  return { service, outcomes, flushed: () => flushed };
}

const openReturn = (over: Record<string, unknown> = {}) => ({
  id: ID,
  kind: 'return',
  orderId: 'order-1',
  statusCode: 'received',
  resolutionType: null,
  deliveryRefused: false,
  ...over,
});

describe('ReturnDeliveryRefusedService (#2787)', () => {
  it('marks an open return refused through one Command, recording the flag before and after', async () => {
    const rc = openReturn();
    const { service, outcomes, flushed } = harness(rc);
    await service.set(ID, true);
    expect(rc.deliveryRefused).toBe(true);
    expect(flushed()).toBe(1);
    expect(outcomes).toEqual([
      expect.objectContaining({
        action: 'return_case.delivery_refused.set',
        objectId: ID,
        before: { deliveryRefused: false },
        after: { deliveryRefused: true },
      }),
    ]);
  });

  it('clears the mark the same way', async () => {
    const rc = openReturn({ deliveryRefused: true });
    const { service, outcomes } = harness(rc);
    await service.set(ID, false);
    expect(rc.deliveryRefused).toBe(false);
    expect(outcomes[0]).toMatchObject({ before: { deliveryRefused: true }, after: { deliveryRefused: false } });
  });

  it('writes nothing and records no entry when the flag already says so', async () => {
    const { service, outcomes, flushed } = harness(openReturn({ deliveryRefused: true }));
    await service.set(ID, true);
    expect(flushed()).toBe(0);
    expect(outcomes).toEqual([expect.objectContaining({ skipAudit: true })]);
  });

  it('refuses a settled case: the settlement was judged by the mark', async () => {
    const rc = openReturn({ statusCode: 'resolved', resolutionType: 'refund' });
    const { service } = harness(rc);
    await expect(service.set(ID, true)).rejects.toMatchObject({
      statusCode: 409,
      code: 'INVALID_TRANSITION',
      details: { code: 'delivery_refused_frozen' },
    });
    expect(rc.deliveryRefused).toBe(false);
  });

  it('refuses a closed case', async () => {
    const { service } = harness(openReturn({ statusCode: 'rejected' }), true);
    await expect(service.set(ID, true)).rejects.toMatchObject({
      statusCode: 409,
      code: 'INVALID_TRANSITION',
      details: { code: 'delivery_refused_closed' },
    });
  });

  it('refuses a complaint: a complaint is about goods that were delivered', async () => {
    const { service } = harness(openReturn({ kind: 'complaint' }));
    await expect(service.set(ID, true)).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
      details: { code: 'delivery_refused_not_a_return' },
    });
  });

  it('answers 404 for a case it cannot see, or a malformed id', async () => {
    await expect(harness(null).service.set(ID, true)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    await expect(harness(openReturn()).service.set('nope', true)).rejects.toMatchObject({ statusCode: 404 });
  });

  // Issue #2787 (coordinator's ruling on PR 2) — a refused parcel is refunded
  // in full until damages can be declared (PR 3): a case already withholding
  // an amount on a line is not marked, and says how to go on.
  it('refuses to mark a case whose line has an amount withheld, and still clears a mark', async () => {
    const rc = openReturn();
    const { service, outcomes } = harness(rc, false, ['item-1']);
    await expect(service.set(ID, true)).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
      details: { code: 'delivery_refused_withheld', returnCaseItemId: 'item-1' },
    });
    expect(rc.deliveryRefused).toBe(false);
    const marked = openReturn({ deliveryRefused: true });
    const clearing = harness(marked, false, ['item-1']);
    await clearing.service.set(ID, false);
    expect(marked.deliveryRefused).toBe(false);
    expect(outcomes).toEqual([]);
  });
});
