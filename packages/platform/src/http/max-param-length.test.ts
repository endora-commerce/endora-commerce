// Issue #2741 — how long a named path parameter may be before the router
// refuses it.
//
// Fastify's router answers `414 FST_ERR_MAX_PARAM_LENGTH` to a request whose
// named parameter is longer than `maxParamLength`, before any hook or handler
// runs. Its default of 100 is shorter than a catalogue URL key (160 characters),
// so `GET /api/v1/catalog/products/resolve/:key` never reached its handler for a
// key of 101–160 characters.
//
// The router measures the parameter after percent-decoding it, in UTF-16 code
// units, so the cases below are the decoded lengths a 160-character key can
// have: 160 for any Basic Multilingual Plane script however long its encoded
// form, and 320 for characters outside it.

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { buildServer } from '../composition/index.js';
import { MAX_PARAM_LENGTH } from './server.js';

const KEY_LENGTH = 160;

let app: FastifyInstance | undefined;

async function startServer(): Promise<FastifyInstance> {
  app = await buildServer({
    sessionCookieSecret: 'test-secret-do-not-use-in-production',
    openApi: { title: 'max param length test', version: 'test', serverUrl: 'http://localhost' },
    disableRateLimit: true,
    modules: [
      (instance): void => {
        instance.get<{ Params: { key: string } }>('/test-resolve/:key', async (request) => ({
          key: request.params.key,
        }));
      },
    ],
  });
  await app.ready();
  return app;
}

async function resolveKey(key: string): Promise<{ statusCode: number; body: string; encodedLength: number }> {
  const server = app ?? (await startServer());
  const encoded = encodeURIComponent(key);
  const response = await server.inject({ method: 'GET', url: `/test-resolve/${encoded}` });
  return { statusCode: response.statusCode, body: response.body, encodedLength: encoded.length };
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('buildServer named-parameter length', () => {
  it('reaches the handler with a 160-character key', async () => {
    const key = 'a'.repeat(KEY_LENGTH);
    const response = await resolveKey(key);
    expect(response.statusCode, response.body).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ key });
  });

  it('reaches the handler with a 160-character Cyrillic key, percent-encoded to 960 characters', async () => {
    const key = 'ж'.repeat(KEY_LENGTH);
    const response = await resolveKey(key);
    expect(response.encodedLength).toBe(KEY_LENGTH * 6);
    expect(response.statusCode, response.body).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ key });
  });

  it('reaches the handler with a 160-character CJK key, percent-encoded to 1440 characters', async () => {
    const key = '漢'.repeat(KEY_LENGTH);
    const response = await resolveKey(key);
    expect(response.encodedLength).toBe(KEY_LENGTH * 9);
    expect(response.statusCode, response.body).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ key });
  });

  it('reaches the handler with a key of 160 characters outside the Basic Multilingual Plane', async () => {
    const key = '𝔞'.repeat(KEY_LENGTH);
    expect(key.length).toBe(KEY_LENGTH * 2);
    const response = await resolveKey(key);
    expect(response.statusCode, response.body).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ key });
  });

  it('passes a parameter of exactly MAX_PARAM_LENGTH and refuses one code unit more', async () => {
    expect((await resolveKey('a'.repeat(MAX_PARAM_LENGTH))).statusCode).toBe(200);
    expect((await resolveKey('a'.repeat(MAX_PARAM_LENGTH + 1))).statusCode).toBe(414);
  });

  it('still refuses a parameter far longer than any key, before the handler runs', async () => {
    const response = await resolveKey('a'.repeat(10_000));
    expect(response.statusCode).toBe(414);
    expect(response.body).toContain('FST_ERR_MAX_PARAM_LENGTH');
  });
});
