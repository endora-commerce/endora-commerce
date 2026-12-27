import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GaxiosError, Storage, type StorageOptions } from '@google-cloud/storage';
import { GCS_MAX_RETRIES, gcsRetryOptions } from './gcs-retry.js';
import { BackendUnavailableError, isObjectNotFound } from './errors.js';

// The real `@google-cloud/storage` 9 client against a local HTTP server that
// answers like the GCS JSON API, so retries and error shapes are the library's
// own, not a mock's. `apiKey` keeps google-auth-library from fetching a token.
//
// Why `gcsRetryOptions` exists: in 9.x the storage transport hands gaxios a
// custom `shouldRetry`, and gaxios then skips its own attempt counter, so an
// idempotent request (bucket.exists, createReadStream) failing with a
// retryable status or a network error is retried without end. The last case
// below records that; when it starts failing, the library bounds retries again
// and `gcsRetryOptions.retryableErrorFn` can go.

let server: Server;
let endpoint: string;
let requests: string[] = [];
let answer: (count: number) => number = () => 200;

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const status = answer(requests.length);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(
      status === 200
        ? JSON.stringify({ name: 'x', bucket: 'media-bucket' })
        : JSON.stringify({ error: { code: status, message: `status ${status}` } }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests = [];
  answer = () => 200;
});

function client(options: Partial<StorageOptions> = { retryOptions: gcsRetryOptions }) {
  return new Storage({ apiEndpoint: endpoint, projectId: 'test-project', apiKey: 'test-key', ...options });
}

function readAll(stream: NodeJS.ReadableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.on('error', reject);
    stream.on('data', () => {});
    stream.on('end', resolve);
  });
}

describe('gcsRetryOptions — bounded retries on @google-cloud/storage 9', () => {
  it('stops bucket.exists after the configured retries on a persistent 503', async () => {
    answer = () => 503;
    const err = await client().bucket('media-bucket').exists().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GaxiosError);
    expect((err as GaxiosError).status).toBe(503);
    expect(requests).toHaveLength(1 + GCS_MAX_RETRIES);
  });

  it('stops createReadStream after the configured retries on a persistent 503', async () => {
    answer = () => 503;
    const file = client().bucket('media-bucket').file('aa/bb/x.pdf');
    const err = await readAll(file.createReadStream()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GaxiosError);
    expect(requests).toHaveLength(1 + GCS_MAX_RETRIES);
  });

  it('still rides out a transient 503', async () => {
    answer = (count) => (count === 1 ? 503 : 200);
    await expect(client().bucket('media-bucket').exists()).resolves.toEqual([true]);
    expect(requests).toHaveLength(2);
  });

  it('stops after the configured retries on a network failure', async () => {
    const unreachable = new Storage({
      apiEndpoint: 'http://127.0.0.1:1',
      projectId: 'test-project',
      apiKey: 'test-key',
      retryOptions: gcsRetryOptions,
    });
    const err = await unreachable.bucket('media-bucket').exists().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GaxiosError);
    expect((err as GaxiosError).code).toBe('ECONNREFUSED');
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(false);
  });

  it('does not retry a 404, 403 or 412', async () => {
    for (const status of [404, 403, 412]) {
      requests = [];
      answer = () => status;
      const file = client().bucket('media-bucket').file('aa/bb/x.pdf');
      await expect(readAll(file.createReadStream())).rejects.toBeInstanceOf(GaxiosError);
      expect(requests).toHaveLength(1);
    }
  });
});

describe('the errors the real client rejects with', () => {
  it('a delete of a missing object counts as not found; 403 and 412 do not', async () => {
    const file = client().bucket('media-bucket').file('aa/bb/x.pdf');
    for (const [status, notFound] of [
      [404, true],
      [403, false],
      [412, false],
    ] as const) {
      answer = () => status;
      const err = await file.delete({ ignoreNotFound: false }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GaxiosError);
      expect((err as GaxiosError).status).toBe(status);
      expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(notFound);
    }
  });

  it('a read of a missing object counts as not found', async () => {
    answer = () => 404;
    const file = client().bucket('media-bucket').file('aa/bb/x.pdf');
    const err = await readAll(file.createReadStream()).catch((e: unknown) => e);
    expect(isObjectNotFound(err)).toBe(true);
  });

  it('bucket.exists answers false on a 404 rather than throwing', async () => {
    answer = () => 404;
    await expect(client().bucket('media-bucket').exists()).resolves.toEqual([false]);
  });

  it('a delete is not retried on a 503 (no precondition, so not idempotent)', async () => {
    answer = () => 503;
    const file = client().bucket('media-bucket').file('aa/bb/x.pdf');
    await expect(file.delete({ ignoreNotFound: false })).rejects.toBeInstanceOf(GaxiosError);
    expect(requests).toHaveLength(1);
  });
});

describe('the library default, recorded', () => {
  it('retries an idempotent request past maxRetries without gcsRetryOptions', async () => {
    // The server ends the loop itself by answering 404 from the 12th request on.
    answer = (count) => (count < 12 ? 503 : 404);
    await expect(client({}).bucket('media-bucket').exists()).resolves.toEqual([false]);
    expect(requests.length).toBeGreaterThan(1 + GCS_MAX_RETRIES);
  });
});
