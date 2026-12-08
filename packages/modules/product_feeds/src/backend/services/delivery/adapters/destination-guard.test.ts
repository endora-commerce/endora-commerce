import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import type { Client as FtpClient } from 'basic-ftp';
import type SftpClient from 'ssh2-sftp-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedDeliveryTarget } from '../delivery-adapter.interface.js';
import { FtpDeliveryAdapter } from './ftp-delivery-adapter.js';
import { HttpDeliveryAdapter } from './http-delivery-adapter.js';
import { SftpDeliveryAdapter } from './sftp-delivery-adapter.js';

/**
 * A feed delivery connects only to a public address — or one the deployment
 * allow-lists — and to exactly the address that was checked: the adapter
 * resolves the host once, refuses before connecting when any answer is not
 * allowed, and connects to the checked address rather than to the name. A
 * refusal says only that the destination is not allowed.
 */

function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const NOTHING_ALLOWED = parseOutboundAllowList(undefined);

function target(over: Partial<FeedDeliveryTarget>): FeedDeliveryTarget {
  return {
    protocol: 'ftp',
    host: 'files.partner.example',
    port: null,
    username: 'feeds',
    password: 'pw',
    privateKey: null,
    directoryPath: null,
    passiveMode: true,
    requestUrl: null,
    headers: {},
    ...over,
  };
}

function fakeFtp() {
  const access = vi.fn(async (_options: unknown) => undefined);
  const client = {
    access,
    cd: vi.fn(async () => undefined),
    ensureDir: vi.fn(async () => undefined),
    uploadFrom: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    close: vi.fn(),
  };
  return { client: client as unknown as FtpClient, access };
}

function fakeSftp() {
  const connect = vi.fn(async (_options: unknown) => undefined);
  const client = {
    connect,
    exists: vi.fn(async () => 'd'),
    mkdir: vi.fn(async () => undefined),
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    end: vi.fn(async () => undefined),
  };
  return { client: client as unknown as SftpClient, connect };
}

describe('FTP delivery', () => {
  it('refuses a host resolving to a non-public address before connecting', async () => {
    const { client, access } = fakeFtp();
    const adapter = new FtpDeliveryAdapter({
      createClient: () => client,
      destination: { resolve: table({ 'files.partner.example': ['192.168.1.20'] }), allowList: NOTHING_ALLOWED },
    });
    await expect(adapter.check(target({}))).rejects.toMatchObject({
      reason: 'target_refused',
      message: 'The destination is not allowed.',
    });
    expect(access).not.toHaveBeenCalled();
  });

  it('connects to the checked address, keeping the name for TLS', async () => {
    const { client, access } = fakeFtp();
    const adapter = new FtpDeliveryAdapter({
      createClient: () => client,
      destination: { resolve: table({ 'files.partner.example': ['93.184.216.34'] }), allowList: NOTHING_ALLOWED },
    });
    await adapter.check(target({}));
    expect(access).toHaveBeenCalled();
    expect(access.mock.calls[0]?.[0]).toMatchObject({
      host: '93.184.216.34',
      secureOptions: { servername: 'files.partner.example' },
    });
  });
});

describe('SFTP delivery', () => {
  it('refuses a literal loopback host before connecting', async () => {
    const { client, connect } = fakeSftp();
    const adapter = new SftpDeliveryAdapter({
      createClient: () => client,
      destination: { resolve: table({}), allowList: NOTHING_ALLOWED },
    });
    await expect(adapter.check(target({ protocol: 'sftp', host: '127.0.0.1' }))).rejects.toMatchObject({
      reason: 'target_refused',
    });
    expect(connect).not.toHaveBeenCalled();
  });

  it('connects to the checked address', async () => {
    const { client, connect } = fakeSftp();
    const adapter = new SftpDeliveryAdapter({
      createClient: () => client,
      destination: { resolve: table({ 'files.partner.example': ['93.184.216.34'] }), allowList: NOTHING_ALLOWED },
    });
    await adapter.check(target({ protocol: 'sftp' }));
    expect(connect.mock.calls[0]?.[0]).toMatchObject({ host: '93.184.216.34' });
  });
});

describe('HTTP delivery', () => {
  let server: Server;
  let port: number;
  let bodies: string[];

  beforeEach(async () => {
    bodies = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        bodies.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const send = (adapter: HttpDeliveryAdapter) =>
    adapter.send({
      body: Readable.from([Buffer.from('id,title\n1,Widget\n')]),
      filename: 'feed.csv',
      contentType: 'text/csv',
      byteSize: null,
      target: target({ protocol: 'http', host: null, requestUrl: `https://ingest.partner.example:${port}/feeds` }),
    });

  it('refuses a target resolving to a non-public address, and sends nothing', async () => {
    const adapter = new HttpDeliveryAdapter({
      destination: { resolve: table({ 'ingest.partner.example': ['127.0.0.1'] }), allowList: NOTHING_ALLOWED },
    });
    await expect(send(adapter)).rejects.toMatchObject({ reason: 'target_refused', message: 'The destination is not allowed.' });
    expect(bodies).toHaveLength(0);
  });
});
