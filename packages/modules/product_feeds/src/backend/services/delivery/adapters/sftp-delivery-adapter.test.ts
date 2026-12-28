import { Readable } from 'node:stream';
import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import SftpClient from 'ssh2-sftp-client';
import { describe, expect, it, vi } from 'vitest';
import type { FeedDeliveryTarget } from '../delivery-adapter.interface.js';
import { SftpDeliveryAdapter } from './sftp-delivery-adapter.js';

/**
 * What the SFTP adapter relies on from `ssh2-sftp-client`, pinned so a major
 * upgrade of the library cannot change it silently: the package loads as a
 * constructible default export, the adapter passes `connect` only options the
 * library and `ssh2` understand, it connects exactly once per attempt (the
 * caller owns the retry), a refused login is told apart from an unreachable
 * host, and the upload goes to `<name>.part` and is renamed into place.
 */

const PUBLIC: OutboundResolver = async () => [{ address: '93.184.216.34', family: 4 }];

function target(over: Partial<FeedDeliveryTarget> = {}): FeedDeliveryTarget {
  return {
    protocol: 'sftp',
    host: 'files.partner.example',
    port: 2222,
    username: 'feeds',
    password: 'pw',
    privateKey: null,
    directoryPath: 'incoming/feeds',
    passiveMode: false,
    requestUrl: null,
    headers: {},
    ...over,
  };
}

function fakeSftp(over: Partial<Record<string, (...args: unknown[]) => Promise<unknown>>> = {}) {
  const client = {
    connect: vi.fn(async (_options: unknown) => undefined),
    exists: vi.fn(async (_path: string): Promise<unknown> => 'd'),
    mkdir: vi.fn(async (_path: string, _recursive?: boolean) => undefined),
    put: vi.fn(async (_input: unknown, _path: string) => undefined),
    delete: vi.fn(async (_path: string, _notFoundOk?: boolean) => undefined),
    rename: vi.fn(async (_from: string, _to: string) => undefined),
    end: vi.fn(async () => true),
    ...over,
  };
  return client;
}

function adapterFor(client: ReturnType<typeof fakeSftp>): SftpDeliveryAdapter {
  return new SftpDeliveryAdapter({
    createClient: () => client as unknown as SftpClient,
    connectTimeoutMs: 1234,
    destination: { resolve: PUBLIC, allowList: parseOutboundAllowList(undefined) },
  });
}

describe('ssh2-sftp-client as the adapter loads it', () => {
  it('is a constructible default export carrying every method the adapter calls', () => {
    expect(typeof SftpClient).toBe('function');
    const client = new SftpClient();
    for (const method of ['connect', 'exists', 'mkdir', 'put', 'delete', 'rename', 'end'] as const) {
      expect(typeof client[method]).toBe('function');
    }
  });
});

describe('SftpDeliveryAdapter', () => {
  it('connects once with only the options ssh2 understands', async () => {
    const client = fakeSftp();
    await adapterFor(client).check(target({ privateKey: 'KEY' }));
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.connect.mock.calls[0]?.[0]).toStrictEqual({
      host: '93.184.216.34',
      port: 2222,
      username: 'feeds',
      password: 'pw',
      privateKey: 'KEY',
      readyTimeout: 1234,
    });
  });

  it('defaults the port to 22 and leaves out an absent password', async () => {
    const client = fakeSftp();
    await adapterFor(client).check(target({ port: null, password: null, privateKey: 'KEY' }));
    expect(client.connect.mock.calls[0]?.[0]).toStrictEqual({
      host: '93.184.216.34',
      port: 22,
      username: 'feeds',
      privateKey: 'KEY',
      readyTimeout: 1234,
    });
  });

  it('reports a refused login as authentication_failed, after a single attempt, and closes', async () => {
    const client = fakeSftp({
      connect: vi.fn(async () => {
        throw new Error('connect: All configured authentication methods failed');
      }),
    });
    await expect(adapterFor(client).check(target())).rejects.toMatchObject({
      reason: 'authentication_failed',
    });
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('reports an unreachable host as connection_failed', async () => {
    const client = fakeSftp({
      connect: vi.fn(async () => {
        throw Object.assign(new Error('connect: getConnection: connect ECONNREFUSED 93.184.216.34:2222'), {
          code: 'ECONNREFUSED',
        });
      }),
    });
    await expect(adapterFor(client).check(target())).rejects.toMatchObject({
      reason: 'connection_failed',
    });
  });

  it('uploads to <name>.part, removes the previous file and renames into place', async () => {
    const client = fakeSftp();
    await adapterFor(client).send({
      body: Readable.from([Buffer.from('id\n1\n')]),
      filename: 'feed.csv',
      contentType: 'text/csv',
      byteSize: null,
      target: target(),
    });
    expect(client.put.mock.calls[0]?.[1]).toBe('/incoming/feeds/feed.csv.part');
    expect(client.delete).toHaveBeenCalledWith('/incoming/feeds/feed.csv', true);
    expect(client.rename).toHaveBeenCalledWith('/incoming/feeds/feed.csv.part', '/incoming/feeds/feed.csv');
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('creates a missing directory chain recursively before uploading', async () => {
    const client = fakeSftp({ exists: async () => false });
    await adapterFor(client).send({
      body: Readable.from([Buffer.from('x')]),
      filename: 'feed.csv',
      contentType: 'text/csv',
      byteSize: null,
      target: target(),
    });
    expect(client.mkdir).toHaveBeenCalledWith('/incoming/feeds', true);
  });
});
