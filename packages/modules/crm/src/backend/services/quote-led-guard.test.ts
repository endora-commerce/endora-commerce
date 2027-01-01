import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { HttpError } from '@endora-commerce/platform/http';

let actor: { kind: string; id?: string } | null = null;
vi.mock('@endora-commerce/platform/tenancy', async () => ({
  ...(await vi.importActual<object>('@endora-commerce/platform/tenancy')),
  getTenantContext: () => (actor === null ? undefined : { mode: 'all', actor }),
}));
import { QuoteLedGuard, QuoteLedQuotes, quoteLedManaged, type QuoteLedManagedToken } from './quote-led-guard.js';

/**
 * `specs/209-quote-led-crm/` FR-003, FR-031, FR-032 (Q13), FR-005 (Q7) — the guard behind every
 * operator refusal: with the mode off it refuses nothing and reads nothing; with it on it refuses
 * a quote's opportunity only, never a classic one.
 */
const OPP = '33333333-3333-4333-8333-333333333333';
const TOKENS: QuoteLedManagedToken[] = ['create', 'link', 'owner', 'value', 'managed_field', 'closing_stage', 'shared_stage', 'delete'];

function guard(options: { mode: boolean; paired?: boolean; quotesPresent?: boolean }) {
  const settings = { get: vi.fn(async () => options.mode) } as never;
  const execute = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (/for share/.test(sql)) return options.paired ? [{ id: 'pair' }] : [];
    return options.paired ? [{ opportunity_id: OPP, quote_request_id: 'q1', quote_business_id: 'QR-1' }] : [];
  });
  const em = { execute } as never;
  return { guard: new QuoteLedGuard(settings, () => options.quotesPresent ?? true), em, execute };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error as HttpError;
  }
}

describe('QuoteLedGuard', () => {
  it.each(TOKENS)('quoteLedManaged(%s) is 409 CRM_QUOTE_LED_MANAGED with a sentence and the token, never a raw code', (token) => {
    const error = quoteLedManaged(token, OPP);
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe(ERROR_CODES.CRM_QUOTE_LED_MANAGED);
    expect(error.details).toMatchObject({ code: token, opportunityId: OPP });
    expect(error.message).toMatch(/^[A-Z].*\.$/);
    expect(error.message).not.toMatch(/CRM_|_/);
  });

  it('mode off: refuses nothing and does not even read the pairing (FR-003)', async () => {
    const { guard: g, em, execute } = guard({ mode: false, paired: true });
    expect(await refusal(g.refuseInMode('create'))).toBeNull();
    expect(await refusal(g.refuseInMode('link', OPP))).toBeNull();
    for (const token of TOKENS) expect(await refusal(g.refuseForQuote(em, OPP, token))).toBeNull();
    expect(execute).not.toHaveBeenCalled();
  });

  it('mode off after a pair exists: its opportunity is ordinary again and nothing is refused (Q7, FR-005)', async () => {
    const { guard: g, em } = guard({ mode: false, paired: true });
    expect(await refusal(g.refuseForQuote(em, OPP, 'closing_stage'))).toBeNull();
    expect(await refusal(g.refuseForQuote(em, OPP, 'delete'))).toBeNull();
    expect((await g.activeQuotesOf(em, [OPP])).size).toBe(0);
  });

  it('mode on: create and link are refused for any opportunity', async () => {
    const { guard: g } = guard({ mode: true });
    expect((await refusal(g.refuseInMode('create')))?.code).toBe(ERROR_CODES.CRM_QUOTE_LED_MANAGED);
    expect((await refusal(g.refuseInMode('link', OPP)))?.details).toMatchObject({ code: 'link' });
  });

  it('mode on: every managed act is refused on a quote’s opportunity', async () => {
    const { guard: g, em } = guard({ mode: true, paired: true });
    for (const token of TOKENS) {
      const error = await refusal(g.refuseForQuote(em, OPP, token));
      expect(error?.code, token).toBe(ERROR_CODES.CRM_QUOTE_LED_MANAGED);
      expect(error?.details, token).toMatchObject({ code: token });
    }
  });

  it('mode on: a classic opportunity (no created pair) is never refused — owner, value, closing, delete (Q13)', async () => {
    const { guard: g, em } = guard({ mode: true, paired: false });
    for (const token of TOKENS) expect(await refusal(g.refuseForQuote(em, OPP, token)), token).toBeNull();
    expect((await g.activeQuotesOf(em, [OPP])).size).toBe(0);
  });

  it('the pairing is asked only for a created state, read for share inside the caller’s transaction', async () => {
    const { guard: g, em, execute } = guard({ mode: true, paired: true });
    await g.isQuoteOpportunity(em, OPP);
    const sql = String(execute.mock.calls[0]![0]);
    expect(sql).toMatch(/"state" = 'created'/);
    expect(sql).toMatch(/for share/);
  });

  it('activeQuotesOf: empty with no ids, with the mode off, or with Quote Requests absent — no query is made', async () => {
    for (const options of [{ mode: true }, { mode: false }, { mode: true, quotesPresent: false }]) {
      const { guard: g, em, execute } = guard({ ...options, paired: true });
      const ids = options.mode && options.quotesPresent !== false ? [] : [OPP];
      expect((await g.activeQuotesOf(em, ids)).size).toBe(0);
      expect(execute).not.toHaveBeenCalled();
    }
  });

  it('activeQuotesOf: maps each opportunity to its quote, de-duplicating ids, in one statement', async () => {
    const { guard: g, em, execute } = guard({ mode: true, paired: true });
    const map = await g.activeQuotesOf(em, [OPP, OPP]);
    expect(map.get(OPP)).toEqual({ id: 'q1', businessId: 'QR-1' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![1]).toEqual([`{${OPP}}`]);
  });

  /** Checkpoint B security review — a quote's id only for a reader who may open quotes. */
  describe('quotesForReader', () => {
    const asAdmin = async <T>(id: string | null, fn: () => Promise<T>): Promise<T> => {
      actor = id === null ? { kind: 'system' } : { kind: 'admin', id };
      try {
        return await fn();
      } finally {
        actor = null;
      }
    };
    function readerGuard(mayOpen: boolean) {
      const settings = { get: vi.fn(async () => true) } as never;
      const execute = vi.fn(async () => [{ opportunity_id: OPP, quote_request_id: 'q1', quote_business_id: 'QR-1' }]);
      const mayOpenQuotes = vi.fn(async () => mayOpen);
      return { g: new QuoteLedQuotes({
        guard: new QuoteLedGuard(settings),
        quotesNarrowed: async () => true,
        mayOpenQuotes,
        visibleQuoteIds: async (ids) => new Set(ids),
      }), em: { execute } as never, mayOpenQuotes };
    }

    it('keeps the id for a reader who may open quotes', async () => {
      const { g, em, mayOpenQuotes } = readerGuard(true);
      const map = await asAdmin('admin-1', () => g.quotesForReader(em, [OPP]));
      expect(map.get(OPP)).toEqual({ id: 'q1', businessId: 'QR-1' });
      expect(mayOpenQuotes).toHaveBeenCalledWith('admin-1');
    });

    it('keeps only the number for one who may not, and for no administrator at all', async () => {
      const { g, em } = readerGuard(false);
      expect((await asAdmin('admin-2', () => g.quotesForReader(em, [OPP]))).get(OPP)).toEqual({ businessId: 'QR-1' });
      const open = readerGuard(true);
      expect((await asAdmin(null, () => open.g.quotesForReader(open.em, [OPP]))).get(OPP)).toEqual({ businessId: 'QR-1' });
      expect(open.mayOpenQuotes).not.toHaveBeenCalled();
    });

    it('drops a quote hidden from the caller altogether, its number too', async () => {
      const settings = { get: vi.fn(async () => true) } as never;
      const em = {
        execute: vi.fn(async () => [
          { opportunity_id: OPP, quote_request_id: 'q1', quote_business_id: 'QR-1' },
          { opportunity_id: 'opp-2', quote_request_id: 'q2', quote_business_id: 'QR-2' },
        ]),
      } as never;
      const visibleQuoteIds = vi.fn(async () => new Set(['q2']));
      const read = (narrowed: boolean) => {
        const g = new QuoteLedQuotes({
          guard: new QuoteLedGuard(settings),
          quotesNarrowed: async () => narrowed,
          mayOpenQuotes: async () => true,
          visibleQuoteIds,
        });
        return asAdmin('admin-1', () => g.quotesForReader(em, [OPP, 'opp-2']));
      };
      // With the setting off nothing is asked and nothing is dropped.
      expect([...(await read(false)).keys()]).toEqual([OPP, 'opp-2']);
      expect(visibleQuoteIds).not.toHaveBeenCalled();
      expect([...(await read(true))]).toEqual([['opp-2', { id: 'q2', businessId: 'QR-2' }]]);
    });
  });
});
