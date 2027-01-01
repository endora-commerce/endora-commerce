import { describe, expect, it } from 'vitest';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { QuoteRequestReadService, toQuoteRequestRecord } from './quote-request-read-port.js';

/**
 * `specs/192-quote-request-draft-share/` T006 (research R-3) — the read-port
 * record says whether the customer may see the quote. Operator-side readers
 * (`crm`, `projects`, `organizations`) keep reading unshared quotes; `carts`
 * reads the flag to refuse a customer's conversion of one.
 */
function quote(overrides: Partial<QuoteRequest> = {}): QuoteRequest {
  return Object.assign(new QuoteRequest(), {
    organizationId: '00000000-0000-4000-8000-000000000001',
    customerAccountId: '00000000-0000-4000-8000-000000000002',
    ...overrides,
  });
}

describe('toQuoteRequestRecord — sharing', () => {
  it('a new row is shared by default (every creation path but the operator create)', () => {
    expect(new QuoteRequest().sharedWithCustomer).toBe(true);
    expect(toQuoteRequestRecord(quote()).sharedWithCustomer).toBe(true);
  });

  it('maps an unshared quote as unshared', () => {
    expect(toQuoteRequestRecord(quote({ sharedWithCustomer: false })).sharedWithCustomer).toBe(false);
  });
});

/** `specs/199-quote-request-parties/` T012 (data-model §4) — payer and currency on the record. */
describe('toQuoteRequestRecord — parties and currency', () => {
  it('maps the payer, when it was fixed, and the document currency', () => {
    const fixedAt = new Date('2026-12-02T10:00:00.000Z');
    const record = toQuoteRequestRecord(
      quote({ payerOrganizationId: '00000000-0000-4000-8000-000000000003', payerFixedAt: fixedAt, currency: 'EUR' }),
    );
    expect(record).toMatchObject({
      payerOrganizationId: '00000000-0000-4000-8000-000000000003',
      payerFixedAt: fixedAt,
      currency: 'EUR',
    });
  });

  it('answers null, not absent, for a payer still to be picked and an open payer', () => {
    const record = toQuoteRequestRecord(quote({ currency: 'PLN' }));
    expect(record.payerOrganizationId).toBeNull();
    expect(record.payerFixedAt).toBeNull();
  });
});

/** `specs/219-quote-base-document/` T023 (FR-050) — a *Superseded* quote is closed: never counted open. */
describe('listOpenForOrganizations — Superseded is not open', () => {
  it('asks for the open statuses only, Superseded not among them', async () => {
    const wheres: Array<Record<string, unknown>> = [];
    const em = {
      find: async (_entity: unknown, where: Record<string, unknown>) => {
        wheres.push(where);
        return [];
      },
    };
    // The visibility setting narrows nothing here (`specs/222-quote-request-visibility/`): the subject is the statuses.
    const port = new QuoteRequestReadService((() => em) as never, async (key: string) => key, { current: async () => null, sees: async () => true });
    await port.listOpenForOrganizations(['00000000-0000-4000-8000-000000000001']);
    const statuses = (wheres[0]!['status'] as { $in: string[] }).$in;
    expect(statuses).toEqual(expect.arrayContaining(['Pending', 'Created from admin', 'Approved']));
    expect(statuses).not.toContain('Superseded');
  });
});
