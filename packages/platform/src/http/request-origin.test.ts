// A state-changing request that carries the browser's cookies is answered only
// when the browser says it came from this deployment's own pages: the API's own
// origin, or one of the admin and storefront origins in `CORS_ALLOWED_ORIGINS`.
//
// Driven through `buildServer`, because the property is the composed server's:
// every route, including a multipart one registered by a module, is behind it.

import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildServer } from '../composition/index.js';

const ADMIN = 'https://admin.example.com';
const SHOP = 'https://shop.example.com';
const SIBLING = 'https://files.example.com';
const ELSEWHERE = 'https://elsewhere.test';
const SESSION = { b2b_admin_session: 'session-value' };

let app: FastifyInstance;
let reached: number;

beforeEach(async () => {
  // A trailing slash and stray spaces are how an operator writes it by hand.
  vi.stubEnv('CORS_ALLOWED_ORIGINS', ` ${ADMIN}, ${SHOP}/ `);
  reached = 0;
  app = await buildServer({
    sessionCookieSecret: 'test-secret-do-not-use-in-production',
    openApi: { title: 'request origin test', version: 'test', serverUrl: 'http://localhost' },
    disableRateLimit: true,
    modules: [
      (instance): void => {
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
          instance.route({
            method,
            url: '/probe',
            handler: async () => {
              reached += 1;
              return { ok: true };
            },
          });
        }
      },
    ],
  });
});

afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

function send(options: {
  method?: InjectOptions['method'];
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
}) {
  const method = options.method ?? 'POST';
  const injected: InjectOptions = {
    method,
    url: '/probe',
    headers: { 'content-type': 'application/json', ...options.headers },
    ...(method === 'GET' ? {} : { payload: '{}' }),
    ...(options.cookies ? { cookies: options.cookies } : {}),
  };
  return app.inject(injected);
}

describe('a state-changing request with cookies from a page that is not this deployment’s', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'is refused for %s from a sibling host on the same site, and the handler never runs',
    async (method) => {
      const res = await send({
        method,
        cookies: SESSION,
        headers: { 'sec-fetch-site': 'same-site', origin: SIBLING },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('REQUEST_ORIGIN_NOT_ALLOWED');
      expect(reached).toBe(0);
    },
  );

  it('is refused from another site', async () => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-site': 'cross-site', origin: ELSEWHERE } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('REQUEST_ORIGIN_NOT_ALLOWED');
  });

  it('is refused as a multipart upload from a sibling host', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/probe',
      cookies: SESSION,
      headers: {
        'content-type': 'multipart/form-data; boundary=x',
        'sec-fetch-site': 'same-site',
        origin: SIBLING,
      },
      payload: '--x\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nhello\r\n--x--\r\n',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('REQUEST_ORIGIN_NOT_ALLOWED');
    expect(reached).toBe(0);
  });

  it('is refused from a browser that sends no Sec-Fetch-Site, by its Origin', async () => {
    const res = await send({ cookies: SESSION, headers: { origin: SIBLING } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('REQUEST_ORIGIN_NOT_ALLOWED');
  });

  it('is refused from an opaque origin', async () => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-site': 'cross-site', origin: 'null' } });
    expect(res.statusCode).toBe(403);
  });

  it('is refused when the browser names another site and sends no Origin', async () => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-site': 'same-site' } });
    expect(res.statusCode).toBe(403);
  });

  it('is refused when the Origin only resembles a configured one', async () => {
    const res = await send({
      cookies: SESSION,
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://admin.example.com.elsewhere.test' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('is refused when the Origin is a configured host on another scheme', async () => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-site': 'cross-site', origin: 'http://admin.example.com' } });
    expect(res.statusCode).toBe(403);
  });
});

describe('requests the check lets through', () => {
  it.each(['same-origin', 'none'])('a request the browser marks %s', async (site) => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-site': site } });
    expect(res.statusCode).toBe(200);
    expect(reached).toBe(1);
  });

  it.each([ADMIN, SHOP])('a same-site request from the configured origin %s', async (origin) => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-site': 'same-site', origin } });
    expect(res.statusCode).toBe(200);
  });

  it('a configured origin written in another case', async () => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-site': 'same-site', origin: 'https://ADMIN.example.com' } });
    expect(res.statusCode).toBe(200);
  });

  it('a browser without Sec-Fetch-Site whose Origin is this host', async () => {
    const res = await send({ cookies: SESSION, headers: { origin: 'http://localhost:80', host: 'localhost:80' } });
    expect(res.statusCode).toBe(200);
  });

  it('a server-to-server call that forwards a session cookie (no Origin, no Sec-Fetch-Site)', async () => {
    const res = await send({ cookies: SESSION, headers: { 'sec-fetch-mode': 'cors' } });
    expect(res.statusCode).toBe(200);
  });

  it('a Bearer-authenticated call from another site, whose cookies are never read', async () => {
    const res = await send({
      cookies: SESSION,
      headers: { authorization: 'Bearer key_123', 'sec-fetch-site': 'cross-site', origin: ELSEWHERE },
    });
    expect(res.statusCode).toBe(200);
  });

  it('a request from another site that carries no cookie at all, such as an inbound webhook', async () => {
    const res = await send({ headers: { 'sec-fetch-site': 'cross-site', origin: ELSEWHERE } });
    expect(res.statusCode).toBe(200);
  });

  it('a read from another site, which changes nothing', async () => {
    const res = await send({ method: 'GET', cookies: SESSION, headers: { 'sec-fetch-site': 'cross-site', origin: ELSEWHERE } });
    expect(res.statusCode).toBe(200);
  });
});
