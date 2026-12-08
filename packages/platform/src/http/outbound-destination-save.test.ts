import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpError } from './error-envelope.js';
import {
  assertOutboundDestination,
  assertOutboundHost,
  outboundDestinationSettingValidator,
  outboundFetch,
  outboundFetchLike,
  parseOutboundAllowList,
  type OutboundResolver,
} from './outbound-destination.js';

/**
 * What a save of an operator-configured destination answers, and the two
 * request shapes the sinks need beside a buffered body: a streamed upload and
 * a `fetch`-shaped function for a library that takes one.
 */

function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const NOTHING_ALLOWED = parseOutboundAllowList(undefined);
const LOOPBACK_ONLY = parseOutboundAllowList('127.0.0.1/32');

async function refusalOf(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

describe('assertOutboundDestination — a URL field on save', () => {
  it('refuses a host resolving inside with 422 OUTBOUND_DESTINATION_NOT_ALLOWED, naming the field', async () => {
    const error = await refusalOf(
      assertOutboundDestination('https://hooks.partner.example/in', {
        field: 'url',
        resolve: table({ 'hooks.partner.example': ['10.0.0.8'] }),
        allowList: NOTHING_ALLOWED,
      }),
    );
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
    expect(error.details).toMatchObject({ field: 'url', reason: 'address' });
  });

  it('refuses a literal internal address and a scheme the field does not take', async () => {
    const literal = await refusalOf(
      assertOutboundDestination('http://169.254.169.254/latest', { field: 'url', allowList: NOTHING_ALLOWED }),
    );
    expect(literal.details).toMatchObject({ reason: 'address' });
    const scheme = await refusalOf(
      assertOutboundDestination('ftp://partner.example/', { field: 'url', allowList: NOTHING_ALLOWED }),
    );
    expect(scheme.details).toMatchObject({ reason: 'scheme' });
  });

  it('accepts a host that does not resolve yet — the request-time check still holds', async () => {
    const url = await assertOutboundDestination('https://not-live-yet.partner.example/in', {
      field: 'url',
      resolve: table({}),
      allowList: NOTHING_ALLOWED,
    });
    expect(url.hostname).toBe('not-live-yet.partner.example');
  });

  it('accepts a public destination and an allow-listed internal one', async () => {
    await expect(
      assertOutboundDestination('https://hooks.partner.example/in', {
        field: 'url',
        resolve: table({ 'hooks.partner.example': ['93.184.216.34'] }),
        allowList: NOTHING_ALLOWED,
      }),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertOutboundDestination('http://localhost:8080/in', {
        field: 'url',
        resolve: table({ localhost: ['127.0.0.1'] }),
        allowList: LOOPBACK_ONLY,
      }),
    ).resolves.toBeInstanceOf(URL);
  });
});

describe('assertOutboundHost — a bare host field on save (FTP, SFTP, SMTP)', () => {
  it('refuses a host resolving inside, and a literal internal address', async () => {
    const named = await refusalOf(
      assertOutboundHost('ftp.partner.example', {
        field: 'host',
        resolve: table({ 'ftp.partner.example': ['192.168.10.2'] }),
        allowList: NOTHING_ALLOWED,
      }),
    );
    expect(named.details).toMatchObject({ field: 'host', reason: 'address' });
    const literal = await refusalOf(assertOutboundHost('127.0.0.1', { field: 'host', allowList: NOTHING_ALLOWED }));
    expect(literal.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
  });

  it('refuses something that is not a host name', async () => {
    const error = await refusalOf(
      assertOutboundHost('https://ftp.partner.example/', { field: 'host', allowList: NOTHING_ALLOWED }),
    );
    expect(error.details).toMatchObject({ reason: 'host' });
  });

  it('accepts a public host and an unresolved one', async () => {
    await expect(
      assertOutboundHost('ftp.partner.example', {
        field: 'host',
        resolve: table({ 'ftp.partner.example': ['93.184.216.34'] }),
        allowList: NOTHING_ALLOWED,
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertOutboundHost('later.partner.example', { field: 'host', resolve: table({}), allowList: NOTHING_ALLOWED }),
    ).resolves.toBeUndefined();
  });
});

describe('outboundDestinationSettingValidator — a setting holding a destination URL', () => {
  const validator = outboundDestinationSettingValidator({
    contributorModuleId: 'google_tag_manager',
    codes: ['google_tag_manager.server_container_url'],
    destination: { resolve: table({ 'sgtm.partner.example': ['10.0.0.1'], 'sgtm.public.example': ['93.184.216.34'] }), allowList: NOTHING_ALLOWED },
  });
  const input = (proposedValue: unknown) => ({
    code: 'google_tag_manager.server_container_url',
    ownerModuleId: 'google_tag_manager',
    proposedValue,
    projection: [],
  });

  it('answers for the codes it names, on behalf of its module', () => {
    expect(validator.contributorModuleId).toBe('google_tag_manager');
    expect(validator.codes).toEqual(['google_tag_manager.server_container_url']);
  });

  it('refuses a URL resolving inside, naming the setting as the field', async () => {
    const error = await refusalOf(validator.validate(input('https://sgtm.partner.example') as never));
    expect(error.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
    expect(error.details).toMatchObject({ field: 'google_tag_manager.server_container_url', reason: 'address' });
  });

  it('accepts a blank value, which switches the destination off, and a public one', async () => {
    await expect(validator.validate(input('') as never)).resolves.toBeUndefined();
    await expect(validator.validate(input('  ') as never)).resolves.toBeUndefined();
    await expect(validator.validate(input('https://sgtm.public.example') as never)).resolves.toBeUndefined();
  });
});

describe('request shapes the sinks need', () => {
  let server: Server;
  let port: number;
  let received: { body: string; headers: Record<string, string | string[] | undefined>; method: string }[];

  beforeEach(async () => {
    received = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ body: Buffer.concat(chunks).toString('utf8'), headers: req.headers, method: req.method ?? '' });
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('streams a body it is given as a stream', async () => {
    const response = await outboundFetch(
      `http://127.0.0.1:${port}/upload`,
      { method: 'POST', body: Readable.from([Buffer.from('line 1\n'), Buffer.from('line 2\n')]) },
      { allowList: LOOPBACK_ONLY },
    );
    expect(response.status).toBe(201);
    expect(received[0]?.body).toBe('line 1\nline 2\n');
  });

  it('offers a fetch-shaped function with the same guard, for a library that takes one', async () => {
    const fetchLike = outboundFetchLike({ allowList: LOOPBACK_ONLY });
    const response = await fetchLike(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: new Headers({ 'content-type': 'application/json', 'x-one': '1' }),
      body: '{"a":1}',
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(received[0]).toMatchObject({ method: 'POST', body: '{"a":1}' });
    expect(received[0]?.headers['x-one']).toBe('1');

    const refusing = outboundFetchLike({ allowList: NOTHING_ALLOWED });
    await expect(refusing(`http://127.0.0.1:${port}/hook`, { method: 'POST', body: 'x' })).rejects.toMatchObject({
      name: 'OutboundDestinationRefusedError',
    });
    expect(received).toHaveLength(1);
  });
});
