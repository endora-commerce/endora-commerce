import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import { describe, expect, it } from 'vitest';
import { SmtpProvider } from './smtp-provider.js';

/**
 * The SMTP host comes from an operator-configured credential: the provider
 * connects only to a public address (or one the deployment allow-lists), to
 * the address it checked, and says no more than that a refused host is not
 * allowed.
 */

function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const NOTHING_ALLOWED = parseOutboundAllowList(undefined);

const config = { host: 'smtp.partner.example', port: 587, secure: false, username: 'u', password: 'p' };

describe('SmtpProvider destination', () => {
  it('refuses a host resolving to a non-public address, before connecting', async () => {
    const provider = new SmtpProvider(config, {
      destination: { resolve: table({ 'smtp.partner.example': ['10.1.1.1'] }), allowList: NOTHING_ALLOWED },
    });
    await expect(provider.verify()).resolves.toEqual({ ok: false, error: 'destination not allowed' });
    await expect(
      provider.send({ to: 'a@b.example', fromEmail: 'shop@b.example', subject: 's', text: 't', html: '<p>t</p>' } as never),
    ).rejects.toMatchObject({ name: 'OutboundDestinationRefusedError' });
  });
});
