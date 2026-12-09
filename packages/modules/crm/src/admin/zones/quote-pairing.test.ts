import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QuoteLedPairing } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';

const quoteRequestPairing = vi.fn<(id: string) => Promise<QuoteLedPairing>>();
vi.mock('../api.js', () => ({ crmApi: { quoteRequestPairing: (id: string) => quoteRequestPairing(id) } }));
const unauthorized: Array<() => void> = [];
vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  onUnauthorized: (listener: () => void) => {
    unauthorized.push(listener);
    return (): void => {};
  },
}));

const {
  default: quoteHasOpportunity,
  PAIRING_REUSE_MS,
  forgetQuotePairings,
  pairedOpportunityId,
  readQuotePairing,
  setQuotePairingScope,
} =
  await import('./quote-pairing.js');
const { default: quoteOpportunityProps } = await import('./quote-pairing-forward.js');

/**
 * `specs/203-quote-led-crm/` T060 — the quote page's CRM surfaces share one in-flight pairing
 * request per quote id, show an Opportunity only for a `created` (or pre-mode `legacy`) pairing,
 * and read a 404 as "nothing to show", never as an error.
 */

const QUOTE = '00000000-0000-4000-8000-0000000000a1';
const OPP = '00000000-0000-4000-8000-0000000000b1';
const signal = (): AbortSignal => new AbortController().signal;

afterEach(() => {
  quoteRequestPairing.mockReset();
  forgetQuotePairings();
  vi.restoreAllMocks();
});

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('quote pairing', () => {
  it('asks once for the callers of one page, and again on a later page open', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const answer = deferred<QuoteLedPairing>();
    quoteRequestPairing.mockReturnValueOnce(answer.promise);
    const callers = Array.from({ length: 6 }, () => quoteHasOpportunity({ quoteRequestId: QUOTE }, signal()));
    answer.resolve({ state: 'created', opportunityId: OPP });
    expect(await Promise.all(callers)).toEqual([true, true, true, true, true, true]);
    // A tab chunk that arrives after the answer still shares it.
    now += PAIRING_REUSE_MS - 1;
    expect(await quoteHasOpportunity({ quoteRequestId: QUOTE }, signal())).toBe(true);
    expect(quoteRequestPairing).toHaveBeenCalledTimes(1);

    now += 2;
    quoteRequestPairing.mockResolvedValueOnce({ state: 'off' });
    expect(await quoteHasOpportunity({ quoteRequestId: QUOTE }, signal())).toBe(false);
    expect(quoteRequestPairing).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed answer', async () => {
    quoteRequestPairing.mockRejectedValueOnce(new Error('network'));
    await expect(readQuotePairing(QUOTE)).rejects.toThrow('network');
    quoteRequestPairing.mockResolvedValueOnce({ state: 'created', opportunityId: OPP });
    await expect(readQuotePairing(QUOTE)).resolves.toEqual({ state: 'created', opportunityId: OPP });
  });

  it("does not let one caller's abort fail the others", async () => {
    const answer = deferred<QuoteLedPairing>();
    quoteRequestPairing.mockReturnValueOnce(answer.promise);
    const leaving = new AbortController();
    const first = readQuotePairing(QUOTE, leaving.signal);
    const second = readQuotePairing(QUOTE, signal());
    leaving.abort();
    answer.resolve({ state: 'created', opportunityId: OPP });
    await expect(first).rejects.toBeDefined();
    await expect(second).resolves.toEqual({ state: 'created', opportunityId: OPP });
  });

  it('shows the Opportunity of a created pairing and of a pre-mode link, and none otherwise', () => {
    expect(pairedOpportunityId({ state: 'created', opportunityId: OPP })).toBe(OPP);
    expect(pairedOpportunityId({ state: 'none', opportunityId: OPP, legacy: true })).toBe(OPP);
    for (const state of ['off', 'none', 'pending', 'failed', 'skipped', 'abandoned', 'detached'] as const) {
      expect(pairedOpportunityId({ state }), state).toBeNull();
    }
    expect(pairedOpportunityId({ state: 'detached', opportunityId: OPP })).toBeNull();
    expect(pairedOpportunityId(null)).toBeNull();
  });

  it('reads a 404 (no quote access) as no tab, and lets any other failure reject', async () => {
    quoteRequestPairing.mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'CRM_DOCUMENT_NOT_FOUND', message: 'not found' } }),
    );
    await expect(quoteHasOpportunity({ quoteRequestId: QUOTE }, signal())).resolves.toBe(false);
    forgetQuotePairings();
    quoteRequestPairing.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'boom' } }));
    await expect(quoteHasOpportunity({ quoteRequestId: QUOTE }, signal())).rejects.toBeInstanceOf(ApiError);
  });

  it('forwards the Opportunity tabs with the paired Opportunity, and none without one', async () => {
    quoteRequestPairing.mockResolvedValueOnce({ state: 'created', opportunityId: OPP });
    await expect(quoteOpportunityProps({ quoteRequestId: QUOTE }, signal())).resolves.toEqual({ opportunityId: OPP });
    forgetQuotePairings();
    quoteRequestPairing.mockResolvedValueOnce({ state: 'off' });
    await expect(quoteOpportunityProps({ quoteRequestId: QUOTE }, signal())).resolves.toBeNull();
  });
});

/** Checkpoint B — the shared answers are the reader's, never reused across readers or modes. */
describe('quote pairing — whose answers', () => {
  it('asks again after another reader signs in, or the surface flags change', async () => {
    setQuotePairingScope('user-a|mode-on');
    quoteRequestPairing.mockResolvedValue({ state: 'created', opportunityId: OPP });
    await readQuotePairing(QUOTE);
    await readQuotePairing(QUOTE);
    expect(quoteRequestPairing).toHaveBeenCalledTimes(1);
    setQuotePairingScope('user-b|mode-on');
    await readQuotePairing(QUOTE);
    expect(quoteRequestPairing).toHaveBeenCalledTimes(2);
    setQuotePairingScope('user-b|mode-off');
    await readQuotePairing(QUOTE);
    expect(quoteRequestPairing).toHaveBeenCalledTimes(3);
  });

  it('asks again once the server ended the session (401)', async () => {
    quoteRequestPairing.mockResolvedValue({ state: 'created', opportunityId: OPP });
    await readQuotePairing(QUOTE);
    expect(unauthorized.length).toBeGreaterThan(0);
    for (const listener of unauthorized) listener();
    await readQuotePairing(QUOTE);
    expect(quoteRequestPairing).toHaveBeenCalledTimes(2);
  });
});
