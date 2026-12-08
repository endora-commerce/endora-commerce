import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Ga4MpClient } from './ga4-mp-client.js';

/**
 * The server-side endpoint is an operator-configured destination: an event is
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

describe('Ga4MpClient destination', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a server-side endpoint resolving to a non-public address, before sending', async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchSpy);
    const client = new Ga4MpClient({
      destination: { resolve: table({ 'sgtm.partner.example': ['172.20.0.3'] }), allowList: NOTHING_ALLOWED },
    });
    await expect(
      client.send(
        { endpoint: 'https://sgtm.partner.example/mp/collect', measurementId: 'G-1', apiSecret: 's' },
        { clientId: 'c', name: 'page_view', params: {}, consent: { analyticsStorage: 'denied' } },
      ),
    ).rejects.toMatchObject({ name: 'OutboundDestinationRefusedError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
