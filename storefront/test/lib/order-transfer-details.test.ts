import { afterEach, describe, expect, it, vi } from 'vitest';
import { getOrderTransferDetails } from '../../lib/api/invoices';

/** Issue #3291 — the page after checkout must not fail, or promise a document, when `invoices` cannot answer. */
describe('getOrderTransferDetails', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));

  it('returns what the API answers, null included', async () => {
    answer(200, { data: { kind: 'proforma', number: 'PF 1' } });
    expect(await getOrderTransferDetails('s', 'o-1')).toEqual({ kind: 'proforma', number: 'PF 1' });
    answer(200, { data: null });
    expect(await getOrderTransferDetails('s', 'o-1')).toBeNull();
  });

  it('falls back to "the shop sends the details" when the module is off', async () => {
    answer(503, { error: { code: 'MODULE_DISABLED', message: 'off' } });
    expect(await getOrderTransferDetails('s', 'o-1')).toEqual({ kind: 'sent_by_shop' });
  });
});
