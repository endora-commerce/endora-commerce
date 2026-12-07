import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OUTBOUND_ALLOW_LIST_ENV,
  OutboundDestinationRefusedError,
  OutboundTransferError,
  checkOutboundDestination,
  classifyOutboundAddress,
  isOutboundAddressAllowed,
  outboundAllowListFromEnv,
  outboundFetch,
  parseOutboundAllowList,
  refuseForbiddenOutboundAddresses,
  resolveOutboundHost,
  validateOutboundUrl,
  type OutboundResolver,
} from './outbound-destination.js';

/**
 * The one guard every operator-configured outbound destination goes through:
 * a webhook target, a feed delivery host, a relay address, a server-side tag
 * container. A destination is a public address unless the deployment lists a
 * network in `OUTBOUND_ALLOWED_CIDRS`.
 *
 * The address rules are exercised without a resolver; the fetch is exercised
 * against a server on the loopback interface, which the tests reach only by
 * putting it on the allow-list, so the refusal and the permitted path are the
 * same code.
 */

/** A resolver answering from a fixed table, so no test depends on real DNS. */
function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const LOOPBACK_ONLY = parseOutboundAllowList('127.0.0.1/32');
const NOTHING_ALLOWED = parseOutboundAllowList(undefined);

describe('classifyOutboundAddress — every class a destination may not be', () => {
  const cases: ReadonlyArray<[string, string]> = [
    ['0.0.0.0', 'unspecified'],
    ['0.1.2.3', 'unspecified'],
    ['127.0.0.1', 'loopback'],
    ['127.255.0.9', 'loopback'],
    ['10.0.0.1', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.254', 'private'],
    ['192.168.1.10', 'private'],
    ['169.254.169.254', 'link_local'],
    ['169.254.0.1', 'link_local'],
    ['100.64.0.1', 'cgnat'],
    ['100.127.255.254', 'cgnat'],
    ['224.0.0.1', 'multicast'],
    ['239.255.255.250', 'multicast'],
    ['240.0.0.1', 'reserved'],
    ['255.255.255.255', 'reserved'],
    ['::', 'unspecified'],
    ['::1', 'loopback'],
    ['fe80::1', 'link_local'],
    ['febf::1', 'link_local'],
    ['fc00::1', 'private'],
    ['fd12:3456:789a::1', 'private'],
    ['ff02::1', 'multicast'],
    ['0:0:0:0:0:0:0:1', 'loopback'],
  ];

  it.each(cases)('classifies %s as %s', (address, expected) => {
    expect(classifyOutboundAddress(address)).toBe(expected);
    expect(isOutboundAddressAllowed(address, NOTHING_ALLOWED)).toBe(false);
  });

  it('unwraps an IPv4-mapped IPv6 address in its dotted, hex and expanded forms', () => {
    expect(classifyOutboundAddress('::ffff:127.0.0.1')).toBe('loopback');
    expect(classifyOutboundAddress('::ffff:a9fe:a9fe')).toBe('link_local');
    expect(classifyOutboundAddress('0:0:0:0:0:ffff:0a00:0001')).toBe('private');
    expect(classifyOutboundAddress('[::ffff:192.168.0.1]')).toBe('private');
  });

  it('unwraps the IPv6 forms that carry an IPv4 address inside them', () => {
    // IPv4-compatible (deprecated), NAT64 and 6to4.
    expect(classifyOutboundAddress('::127.0.0.1')).toBe('loopback');
    expect(classifyOutboundAddress('64:ff9b::a9fe:a9fe')).toBe('link_local');
    expect(classifyOutboundAddress('2002:0a00:0001::1')).toBe('private');
  });

  it('strips an IPv6 zone id before classifying', () => {
    expect(classifyOutboundAddress('fe80::1%eth0')).toBe('link_local');
  });

  it('leaves an ordinary public address alone, on both sides of every boundary', () => {
    for (const address of [
      '93.184.216.34',
      '172.15.255.255',
      '172.32.0.1',
      '100.63.255.255',
      '100.128.0.1',
      '169.253.255.255',
      '223.255.255.255',
      '2606:2800:220:1:248:1893:25c8:1946',
      '::ffff:93.184.216.34',
    ]) {
      expect(classifyOutboundAddress(address), address).toBe('public');
      expect(isOutboundAddressAllowed(address, NOTHING_ALLOWED), address).toBe(true);
    }
  });

  it('calls a string that is no address unknown, and does not allow it', () => {
    expect(classifyOutboundAddress('not-an-address')).toBe('unknown');
    expect(classifyOutboundAddress('1.2.3')).toBe('unknown');
    expect(classifyOutboundAddress('1::2::3')).toBe('unknown');
    expect(isOutboundAddressAllowed('not-an-address', NOTHING_ALLOWED)).toBe(false);
  });
});

describe('the operator allow-list', () => {
  it('is empty when the variable is unset or blank', () => {
    expect(outboundAllowListFromEnv({}).ranges).toHaveLength(0);
    expect(outboundAllowListFromEnv({ [OUTBOUND_ALLOW_LIST_ENV]: '  ' }).ranges).toHaveLength(0);
  });

  it('admits an address inside a listed network and nothing outside it', () => {
    const allowList = outboundAllowListFromEnv({
      [OUTBOUND_ALLOW_LIST_ENV]: '10.20.0.0/16, 127.0.0.1 fd00::/8',
    });
    expect(isOutboundAddressAllowed('10.20.3.4', allowList)).toBe(true);
    expect(isOutboundAddressAllowed('10.21.0.1', allowList)).toBe(false);
    expect(isOutboundAddressAllowed('127.0.0.1', allowList)).toBe(true);
    expect(isOutboundAddressAllowed('127.0.0.2', allowList)).toBe(false);
    expect(isOutboundAddressAllowed('fd00::5', allowList)).toBe(true);
    expect(isOutboundAddressAllowed('fe80::1', allowList)).toBe(false);
    // A mapped form of a listed address is the listed address.
    expect(isOutboundAddressAllowed('::ffff:10.20.0.9', allowList)).toBe(true);
  });

  it('refuses a malformed entry by name rather than ignoring it', () => {
    expect(() => parseOutboundAllowList('10.0.0.0/33')).toThrow(/10\.0\.0\.0\/33/);
    expect(() => parseOutboundAllowList('intranet.local')).toThrow(/intranet\.local/);
    expect(() => parseOutboundAllowList('fd00::/129')).toThrow(OUTBOUND_ALLOW_LIST_ENV);
  });
});

describe('validateOutboundUrl — the shape of a destination, no resolver', () => {
  it('accepts an https URL with a path and a query', () => {
    const verdict = validateOutboundUrl('https://partner.example/v2/hooks?shop=42');
    expect(verdict.ok).toBe(true);
  });

  it('accepts http only where the caller allows it', () => {
    expect(validateOutboundUrl('http://partner.example/hook').ok).toBe(true);
    const verdict = validateOutboundUrl('http://partner.example/hook', { schemes: ['https:'] });
    expect(verdict.ok === false && verdict.reason).toBe('scheme');
  });

  it('refuses a scheme that is not http(s) unless the caller names it', () => {
    for (const raw of ['file:///etc/passwd', 'gopher://partner.example/', 'ftp://partner.example/x']) {
      const verdict = validateOutboundUrl(raw);
      expect(verdict.ok === false && verdict.reason, raw).toBe('scheme');
    }
    expect(validateOutboundUrl('sftp://partner.example/feeds', { schemes: ['sftp:'] }).ok).toBe(true);
  });

  it('refuses credentials in the address, an empty host and an unparseable string', () => {
    expect(validateOutboundUrl('https://user:pass@partner.example/').ok).toBe(false);
    expect(validateOutboundUrl('not a url').ok).toBe(false);
    const verdict = validateOutboundUrl('https://user@partner.example/');
    expect(verdict.ok === false && verdict.reason).toBe('credentials');
  });

  it('refuses a literal address that is not public, in every spelling a URL parser accepts', () => {
    for (const raw of [
      'https://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:8080/',
      'http://2130706433/',
      'http://0x7f.1/',
      'http://017700000001/',
      'http://[::1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[fd00::1]/',
      'http://0.0.0.0/',
    ]) {
      const verdict = validateOutboundUrl(raw);
      expect(verdict.ok === false && verdict.reason, raw).toBe('address');
    }
  });

  it('accepts a listed literal address when the allow-list names it', () => {
    expect(validateOutboundUrl('http://127.0.0.1:8080/', { allowList: LOOPBACK_ONLY }).ok).toBe(true);
  });
});

describe('refuseForbiddenOutboundAddresses', () => {
  it('refuses when ANY resolved address is not public — the split-horizon case', () => {
    const verdict = refuseForbiddenOutboundAddresses('partner.example', ['93.184.216.34', '10.0.0.1']);
    expect(verdict.ok).toBe(false);
  });

  it('refuses a host that resolved to nothing', () => {
    expect(refuseForbiddenOutboundAddresses('partner.example', []).ok).toBe(false);
  });

  it('accepts only public addresses, or listed ones', () => {
    expect(refuseForbiddenOutboundAddresses('partner.example', ['93.184.216.34']).ok).toBe(true);
    expect(refuseForbiddenOutboundAddresses('localhost', ['127.0.0.1'], LOOPBACK_ONLY).ok).toBe(true);
  });
});

describe('checkOutboundDestination — what a save runs', () => {
  it('resolves the host and refuses a name that points inside', async () => {
    const verdict = await checkOutboundDestination('https://hooks.partner.example/in', {
      resolve: table({ 'hooks.partner.example': ['10.1.2.3'] }),
      allowList: NOTHING_ALLOWED,
    });
    expect(verdict.ok === false && verdict.reason).toBe('address');
  });

  it('refuses a host that does not resolve', async () => {
    const verdict = await checkOutboundDestination('https://nowhere.example/', {
      resolve: table({}),
      allowList: NOTHING_ALLOWED,
    });
    expect(verdict.ok === false && verdict.reason).toBe('unresolved');
  });

  it('accepts a host whose every address is public', async () => {
    const verdict = await checkOutboundDestination('https://hooks.partner.example/in', {
      resolve: table({ 'hooks.partner.example': ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'] }),
      allowList: NOTHING_ALLOWED,
    });
    expect(verdict.ok).toBe(true);
  });
});

describe('resolveOutboundHost — what a non-HTTP connection connects to', () => {
  it('answers the validated addresses, so the caller connects to exactly those', async () => {
    const addresses = await resolveOutboundHost('ftp.partner.example', {
      resolve: table({ 'ftp.partner.example': ['93.184.216.34'] }),
      allowList: NOTHING_ALLOWED,
    });
    expect(addresses.map((entry) => entry.address)).toEqual(['93.184.216.34']);
  });

  it('refuses a host that resolves inside, before any connection', async () => {
    await expect(
      resolveOutboundHost('ftp.partner.example', {
        resolve: table({ 'ftp.partner.example': ['192.168.0.10'] }),
        allowList: NOTHING_ALLOWED,
      }),
    ).rejects.toBeInstanceOf(OutboundDestinationRefusedError);
  });

  it('checks a literal address without resolving it', async () => {
    await expect(
      resolveOutboundHost('10.0.0.1', { resolve: table({}), allowList: NOTHING_ALLOWED }),
    ).rejects.toBeInstanceOf(OutboundDestinationRefusedError);
  });
});

describe('outboundFetch — the request itself', () => {
  let server: Server;
  let port: number;
  let handler: (req: IncomingMessage, res: ServerResponse) => void;
  let seen: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[];

  beforeEach(async () => {
    seen = [];
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    };
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        seen.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        handler(req, res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('refuses a name resolving to the loopback interface, and sends nothing', async () => {
    await expect(
      outboundFetch(`http://hooks.partner.example:${port}/in`, { method: 'POST', body: 'x' }, {
        resolve: table({ 'hooks.partner.example': ['127.0.0.1'] }),
        allowList: NOTHING_ALLOWED,
      }),
    ).rejects.toMatchObject({ name: 'OutboundDestinationRefusedError', reason: 'address' });
    expect(seen).toHaveLength(0);
  });

  it('refuses a literal loopback address, and sends nothing', async () => {
    await expect(
      outboundFetch(`http://127.0.0.1:${port}/in`, {}, { allowList: NOTHING_ALLOWED }),
    ).rejects.toBeInstanceOf(OutboundDestinationRefusedError);
    expect(seen).toHaveLength(0);
  });

  it('connects to the address it validated — a name that changes its answer cannot move the request', async () => {
    // The first answer is the one checked and connected to; a second lookup,
    // were one made, would say something else.
    let calls = 0;
    const rebinding: OutboundResolver = async () => {
      calls += 1;
      return calls === 1
        ? [{ address: '127.0.0.1', family: 4 }]
        : [{ address: '10.9.9.9', family: 4 }];
    };
    const response = await outboundFetch(`http://hooks.partner.example:${port}/in`, { method: 'POST', body: '{"a":1}' }, {
      resolve: rebinding,
      allowList: LOOPBACK_ONLY,
    });
    expect(response.status).toBe(200);
    expect(calls).toBe(1);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/in', body: '{"a":1}' });
    expect(seen[0]?.headers['host']).toBe(`hooks.partner.example:${port}`);
  });

  it('refuses at request time a name that was public when it was saved', async () => {
    const saved = await checkOutboundDestination(`http://hooks.partner.example:${port}/in`, {
      resolve: table({ 'hooks.partner.example': ['93.184.216.34'] }),
      allowList: NOTHING_ALLOWED,
    });
    expect(saved.ok).toBe(true);
    await expect(
      outboundFetch(`http://hooks.partner.example:${port}/in`, { method: 'POST', body: 'x' }, {
        resolve: table({ 'hooks.partner.example': ['127.0.0.1'] }),
        allowList: NOTHING_ALLOWED,
      }),
    ).rejects.toBeInstanceOf(OutboundDestinationRefusedError);
    expect(seen).toHaveLength(0);
  });

  it('re-validates every redirect hop and refuses one that points inside', async () => {
    handler = (req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { location: `http://internal.partner.example:${port}/secret` });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end('secret');
    };
    await expect(
      outboundFetch(`http://hooks.partner.example:${port}/start`, {}, {
        resolve: table({
          'hooks.partner.example': ['127.0.0.1'],
          'internal.partner.example': ['10.0.0.7'],
        }),
        allowList: LOOPBACK_ONLY,
      }),
    ).rejects.toMatchObject({ reason: 'address' });
    expect(seen.map((request) => request.url)).toEqual(['/start']);
  });

  it('follows a permitted redirect hop, and drops the headers when the origin changes', async () => {
    handler = (req, res) => {
      if (req.url === '/start') {
        res.writeHead(301, { location: `http://mirror.partner.example:${port}/final` });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end('final');
    };
    const response = await outboundFetch(
      `http://hooks.partner.example:${port}/start`,
      { headers: { authorization: 'Bearer t' } },
      {
        resolve: table({
          'hooks.partner.example': ['127.0.0.1'],
          'mirror.partner.example': ['127.0.0.1'],
        }),
        allowList: LOOPBACK_ONLY,
      },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('final');
    expect(seen.map((request) => request.url)).toEqual(['/start', '/final']);
    expect(seen[0]?.headers['authorization']).toBe('Bearer t');
    expect(seen[1]?.headers['authorization']).toBeUndefined();
  });

  it('stops after a bounded number of hops', async () => {
    handler = (req, res) => {
      res.writeHead(302, { location: `${req.url}x` });
      res.end();
    };
    await expect(
      outboundFetch(`http://127.0.0.1:${port}/r`, {}, { allowList: LOOPBACK_ONLY }),
    ).rejects.toMatchObject({ reason: 'redirects' });
    expect(seen.length).toBeLessThanOrEqual(4);
  });

  it('does not follow a redirect of a request that carries a body', async () => {
    handler = (_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${port}/elsewhere` });
      res.end();
    };
    const response = await outboundFetch(`http://127.0.0.1:${port}/in`, { method: 'POST', body: 'x' }, {
      allowList: LOOPBACK_ONLY,
    });
    expect(response.status).toBe(307);
    expect(seen).toHaveLength(1);
  });

  it('gives up on a destination that does not answer in time', async () => {
    handler = () => {
      /* never answers */
    };
    await expect(
      outboundFetch(`http://127.0.0.1:${port}/slow`, {}, { allowList: LOOPBACK_ONLY, timeoutMs: 100 }),
    ).rejects.toMatchObject({ name: 'OutboundTransferError', kind: 'timeout' });
  });

  it('refuses an answer larger than the limit', async () => {
    handler = (_req, res) => {
      res.writeHead(200);
      res.end(Buffer.alloc(64 * 1024, 1));
    };
    const error = await outboundFetch(`http://127.0.0.1:${port}/big`, {}, {
      allowList: LOOPBACK_ONLY,
      maxResponseBytes: 1024,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OutboundTransferError);
    expect((error as OutboundTransferError).kind).toBe('response_too_large');
  });
});
