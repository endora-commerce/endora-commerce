import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { quoteRequestsModule } from '../plugin.js';

/**
 * `specs/202-product-visibility-rules/` (FR-043) — a write whose Command committed answers unmarked
 * when the "no fixed price" read fails, so the log is the only trace of that failure. Composed by
 * `quoteRequestsModule` **without** a `log`, the service still writes it — to the console — with
 * the whole error object.
 */

const QUOTE_ID = '00000000-0000-4000-8000-0000000001e2';
const ADMIN = { adminUserId: '00000000-0000-4000-8000-0000000001e1', roleLabel: 'Sales' } as never;

afterEach(() => vi.restoreAllMocks());

describe('quoteRequestsModule — the marker-read failure is logged without a composed log', () => {
  it('a failed read after cancel reaches the console fallback with the full err', async () => {
    const quote = Object.assign(new QuoteRequest(), { id: QUOTE_ID, sharedWithCustomer: false });
    const failure = new Error('visibility port unavailable');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dto = { id: QUOTE_ID, items: [] };
    const module = quoteRequestsModule({
      emFactory: () => ({}),
      // Issue #2390 — the write answers what its Command built before the commit.
      commandBus: { run: vi.fn(async () => ({ written: quote, answer: dto })) },
      productVisibility: { assertLinesInCategory: vi.fn(), noFixedPriceLines: vi.fn(async () => Promise.reject(failure)) },
      organizationRoles: () => ({}),
      delivery: {},
    } as never);
    const { adminService } = module.handle();
    vi.spyOn(module.handle().rfqService, 'serializeFull').mockResolvedValue(dto as never);

    const answer = await adminService.cancel(ADMIN, QUOTE_ID, null, undefined);

    expect(answer).toBe(dto);
    expect(consoleError).toHaveBeenCalledTimes(1);
    const [message, logged] = consoleError.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toMatch(/no fixed price/i);
    expect(logged['err']).toBe(failure);
    expect(logged).toMatchObject({ quoteRequestId: QUOTE_ID, operation: 'cancel', operatorKind: 'admin' });
  });
});
