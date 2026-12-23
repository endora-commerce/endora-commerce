import { describe, expect, it, vi } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { RfqAdminService } from './rfq-admin-service.js';

/**
 * `specs/202-product-visibility-rules/` T085b (FR-043, M7, OQ-12, SC-003) — every admin answer of
 * the full quote runs its lines through the visibility shell for the requesting administrator: a
 * line the shell marks gains `noFixedPrice: true`, the others are left as they are, and an answer
 * with nothing marked is the serializer's own object, untouched. Measured against the database in
 * `backend/test/contract/catalog/no-fixed-price-field.contract.test.ts`.
 */

const ADMIN_ID = '00000000-0000-4000-8000-0000000001b1';
const ADMIN = { adminUserId: ADMIN_ID, roleLabel: 'Sales' } as never;
const QUOTE_ID = '00000000-0000-4000-8000-0000000001b2';
const P1 = '00000000-0000-4000-8000-0000000001c1';
const P2 = '00000000-0000-4000-8000-0000000001c2';
const V2 = '00000000-0000-4000-8000-0000000001d2';

function service(marked: readonly boolean[] | Error) {
  const quote = Object.assign(new QuoteRequest(), { id: QUOTE_ID, sharedWithCustomer: false });
  const dto = {
    id: QUOTE_ID,
    items: [
      { id: 'l1', productId: P1, variantId: null, agreedUnitPrice: null },
      { id: 'l2', productId: P2, variantId: V2, agreedUnitPrice: 12 },
    ],
  };
  const noFixedPriceLines = vi.fn(async () => {
    if (marked instanceof Error) throw marked;
    return marked;
  });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const svc = new RfqAdminService({
    emFactory: () => ({ findOne: vi.fn(async () => quote) }),
    quoteVisibility: { current: async () => null, sees: async () => true },
    // Issue #2390 — the write's answer is built inside its Command; the bus answers what that
    // wrapped Command would: what it wrote, and the serializer's view of it (on the create, with
    // its availability warnings).
    commandBus: {
      run: vi.fn(async (command: { action: string }) => ({
        written: quote,
        answer: command.action === 'quote_request.create_on_behalf' ? { quote: dto, warnings: [] } : dto,
      })),
    },
    rfqService: { serializeFull: vi.fn(async () => dto) },
    productVisibility: { assertLinesInCategory: vi.fn(), noFixedPriceLines },
    log,
  } as never);
  return { svc, dto, noFixedPriceLines, log };
}

describe('RfqAdminService — the no-fixed-price marker on an admin quote line (spec 202 T085b)', () => {
  it('marks only the lines the shell marks, whatever their agreed price, for the requesting administrator', async () => {
    const { svc, noFixedPriceLines } = service([false, true]);
    const answer = await svc.cancel(ADMIN, QUOTE_ID, null, undefined);
    expect(noFixedPriceLines).toHaveBeenCalledWith({ kind: 'admin', adminUserId: ADMIN_ID, roleLabel: 'Sales' }, [
      { productId: P1, variantId: null },
      { productId: P2, variantId: V2 },
    ]);
    expect(answer.items[0]).not.toHaveProperty('noFixedPrice');
    expect(answer.items[1]).toEqual({ id: 'l2', productId: P2, variantId: V2, agreedUnitPrice: 12, noFixedPrice: true });
  });

  it('nothing marked: the serializer’s answer itself, with no key added (SC-003)', async () => {
    const { svc, dto } = service([false, false]);
    const answer = await svc.cancel(ADMIN, QUOTE_ID, null, undefined);
    expect(answer).toBe(dto);
    expect(JSON.stringify(answer)).not.toContain('noFixedPrice');
  });

  it.each([
    ['approve', (svc: RfqAdminService) => svc.approve(ADMIN, QUOTE_ID, null, undefined)],
    ['assign', (svc: RfqAdminService) => svc.assign(ADMIN, QUOTE_ID, ADMIN_ID)],
    ['changeParties', (svc: RfqAdminService) => svc.changeParties(ADMIN, QUOTE_ID, null, {} as never)],
    ['modify', (svc: RfqAdminService) => svc.modify(ADMIN, QUOTE_ID, null, {} as never)],
    ['createOnBehalf', async (svc: RfqAdminService) => (await svc.createOnBehalf(ADMIN, {} as never)).quote],
  ])('%s answers through the marker too', async (_name, write) => {
    const { svc, noFixedPriceLines } = service([true, false]);
    const answer = await write(svc);
    expect(noFixedPriceLines).toHaveBeenCalledTimes(1);
    expect(answer.items[0]).toHaveProperty('noFixedPrice', true);
  });

  /**
   * The marker is informational. A write answers after its Command committed, so a failed read of
   * it must not turn a saved change into an error (a retried create would make a second quote): the
   * answer is the one the Command built, unmarked, and the failure is logged in full. The detail read has
   * written nothing and still fails loud.
   */
  describe('the marker read fails after a committed write', () => {
    const failure = Object.assign(new Error('visibility port unavailable'), { code: 'ECONNRESET' });

    it.each([
      ['cancel', (svc: RfqAdminService) => svc.cancel(ADMIN, QUOTE_ID, null, undefined)],
      ['approve', (svc: RfqAdminService) => svc.approve(ADMIN, QUOTE_ID, null, undefined)],
      ['assign', (svc: RfqAdminService) => svc.assign(ADMIN, QUOTE_ID, ADMIN_ID)],
      ['changeParties', (svc: RfqAdminService) => svc.changeParties(ADMIN, QUOTE_ID, null, {} as never)],
      ['modify', (svc: RfqAdminService) => svc.modify(ADMIN, QUOTE_ID, null, {} as never)],
      ['share', (svc: RfqAdminService) => withSystemScope('test: a platform-wide administrator', () => svc.share(ADMIN, QUOTE_ID, null))],
      ['createOnBehalf', async (svc: RfqAdminService) => (await svc.createOnBehalf(ADMIN, {} as never)).quote],
    ])('%s answers the dto with no key, and logs the error with its details', async (operation, write) => {
      const { svc, dto, log } = service(failure);
      const answer = await write(svc);
      expect(answer).toBe(dto);
      expect(JSON.stringify(answer)).not.toContain('noFixedPrice');
      expect(log.error).toHaveBeenCalledTimes(1);
      const [logged, message] = log.error.mock.calls[0] as [Record<string, unknown>, string];
      // The whole error object, not its message: the stack and its own properties travel with it.
      expect(logged['err']).toBe(failure);
      expect(logged).toMatchObject({ quoteRequestId: QUOTE_ID, operation, operatorKind: 'admin' });
      expect(message).toMatch(/no fixed price/i);
    });

    it('the detail read still fails loud', async () => {
      const { svc, log } = service(failure);
      await expect(
        withSystemScope('test: a platform-wide administrator', () => svc.getById(ADMIN, QUOTE_ID)),
      ).rejects.toBe(failure);
      expect(log.error).not.toHaveBeenCalled();
    });
  });
});
