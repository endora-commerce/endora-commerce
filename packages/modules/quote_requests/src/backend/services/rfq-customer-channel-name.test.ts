import { afterEach, describe, expect, it, vi } from 'vitest';
import { RfqService } from './rfq-service.js';

/**
 * `specs/199-quote-request-parties/` FR-024 — the buyer's quote detail names the store the quote is
 * ordered in (`salesChannelName`), as `409 RFQ_CHANNEL_MISMATCH` names it, so the storefront can say
 * which store a refused conversion needs without the name travelling in its URL. The reading and
 * the serializer are stubbed: this is the wiring, `quoteChannelName` is tested on its own and
 * `test/integration/quote_requests/cross-channel-conversion.test.ts` covers the real read.
 */

const RFQ = '00000000-0000-4000-8000-0000000000b1';
const CHANNEL = '00000000-0000-4000-8000-0000000000e1';
const CTX = { customerAccountId: '00000000-0000-4000-8000-0000000000c1', organizationId: '00000000-0000-4000-8000-0000000000a1' };

type Channel = { code: string; name: Record<string, string>; defaultLanguage: string } | null;

function rig(salesChannelId: string | null, channel: Channel | Error) {
  const getById = vi.fn(async (_id: string) => {
    if (channel instanceof Error) throw channel;
    return channel;
  });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new RfqService({
    emFactory: () => ({ flush: async () => undefined }),
    conversionChannels: { getById, storefrontUrl: async () => null, allowHttp: false },
    log,
  } as never);
  const internals = service as unknown as Record<string, unknown>;
  internals['findVisibleForCustomer'] = async () => ({
    id: RFQ,
    salesChannelId,
    lastCustomerSeenRevisionNumber: 1,
    currentRevisionNumber: 1,
  });
  vi.spyOn(service, 'serializeFull').mockResolvedValue({ id: RFQ } as never);
  return { service, getById, log };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getForCustomer — the quote store\'s name (199 FR-024)', () => {
  it('names the quote\'s channel, in its default language', async () => {
    const { service, getById } = rig(CHANNEL, { code: 'eu', name: { en: 'EU store', pl: 'Sklep UE' }, defaultLanguage: 'en' });
    const dto = await service.getForCustomer(RFQ, CTX);
    expect(dto.salesChannelName).toBe('EU store');
    expect(getById).toHaveBeenCalledWith(CHANNEL);
  });

  it('names it in the language the reply is answered in (checkpoint B CR-6)', async () => {
    const { service } = rig(CHANNEL, { code: 'eu', name: { en: 'EU store', pl: 'Sklep UE' }, defaultLanguage: 'en' });
    expect((await service.getForCustomer(RFQ, CTX, { language: 'pl' })).salesChannelName).toBe('Sklep UE');
  });

  it('is null for a channel with no name, or one that no longer reads', async () => {
    expect((await rig(CHANNEL, { code: 'eu', name: { en: ' ' }, defaultLanguage: 'en' }).service.getForCustomer(RFQ, CTX)).salesChannelName).toBeNull();
    expect((await rig(CHANNEL, null).service.getForCustomer(RFQ, CTX)).salesChannelName).toBeNull();
  });

  it('is null, without asking, for a quote recorded on no channel', async () => {
    const { service, getById } = rig(null, null);
    expect((await service.getForCustomer(RFQ, CTX)).salesChannelName).toBeNull();
    expect(getById).not.toHaveBeenCalled();
  });

  // Checkpoint B S-should-1 / CR-7: the name only words one refusal sentence, so a channel read
  // that fails must not fail the buyer's quote page. Logged in full, served as the unnamed case.
  it('serves the quote with no name, and logs the full error, when the channel read throws', async () => {
    const failure = new Error('sales_channels: connection reset');
    const { service, log } = rig(CHANNEL, failure);
    const dto = await service.getForCustomer(RFQ, CTX);
    expect(dto.id).toBe(RFQ);
    expect(dto.salesChannelName).toBeNull();
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure, quoteRequestId: RFQ, salesChannelId: CHANNEL }),
      expect.stringContaining('quote_requests'),
    );
  });
});
