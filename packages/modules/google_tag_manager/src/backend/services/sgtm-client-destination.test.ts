import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SgtmClient } from './sgtm-client.js';

/**
 * The server container URL is an operator-configured destination: an event is
 * sent only to a public address (or one the deployment allow-lists), checked
 * when the request connects.
 */

function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const NOTHING_ALLOWED = parseOutboundAllowList(undefined);

const event = {
  eventId: '6b1f0000-0000-4000-8000-000000000001',
  clientId: '1234567890.1754006400',
  name: 'page_view',
  params: {},
  consent: { analyticsStorage: 'denied' as const },
  page: { location: 'https://shop.example.com/' },
};

describe('SgtmClient destination', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a container URL resolving to a non-public address, before sending', async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const client = new SgtmClient({
      destination: { resolve: table({ 'sgtm.partner.example': ['10.0.0.4'] }), allowList: NOTHING_ALLOWED },
    });
    await expect(client.send({ baseUrl: 'https://sgtm.partner.example', ingestPath: '/data' }, event)).rejects.toMatchObject({
      name: 'OutboundDestinationRefusedError',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
