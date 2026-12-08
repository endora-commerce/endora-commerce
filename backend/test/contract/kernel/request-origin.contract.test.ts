import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_SESSION_COOKIE_NAME } from '@endora-commerce/contracts';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * The composed backend answers a state-changing, cookie-carrying request from a
 * page outside this deployment with 403 `REQUEST_ORIGIN_NOT_ALLOWED`, in the
 * caller's language, before any route runs. The admin and storefront origins
 * the harness runs with are the development defaults of
 * `CORS_ALLOWED_ORIGINS` (`http://localhost:3000`, `http://localhost:3002`).
 */
describe('cookie-carrying writes from outside the deployment', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const signOut = (headers: Record<string, string>) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/admin/logout',
      cookies: { [ADMIN_SESSION_COOKIE_NAME]: `${randomUUID()}.not-a-session` },
      headers,
    });

  it('refuses a sign-out posted from a sibling host, with a sentence in English', async () => {
    const res = await signOut({ 'sec-fetch-site': 'same-site', origin: 'http://files.localhost:3000' });
    expect(res.statusCode).toBe(403);
    const body = res.json() as { error: { code: string; message: string } };
    expect(body.error.code).toBe('REQUEST_ORIGIN_NOT_ALLOWED');
    expect(body.error.message).not.toBe('REQUEST_ORIGIN_NOT_ALLOWED');
    expect(body.error.message.length).toBeGreaterThan(20);
    // Nothing reached the route: the cookie it would have cleared is untouched.
    expect(res.cookies.find((c) => c.name === ADMIN_SESSION_COOKIE_NAME)).toBeUndefined();
  });

  it('words the refusal in Polish for a Polish browser', async () => {
    const en = await signOut({ 'sec-fetch-site': 'cross-site', origin: 'https://elsewhere.test' });
    const pl = await signOut({
      'sec-fetch-site': 'cross-site',
      origin: 'https://elsewhere.test',
      'accept-language': 'pl-PL',
    });
    expect(pl.statusCode).toBe(403);
    expect((pl.json() as { error: { code: string } }).error.code).toBe('REQUEST_ORIGIN_NOT_ALLOWED');
    expect((pl.json() as { error: { message: string } }).error.message).not.toBe(
      (en.json() as { error: { message: string } }).error.message,
    );
  });

  it('answers the same sign-out from the configured admin origin', async () => {
    const res = await signOut({ 'sec-fetch-site': 'same-site', origin: 'http://localhost:3002' });
    expect(res.statusCode).toBe(204);
  });

  it('answers the same sign-out from the storefront server, which sends neither header', async () => {
    const res = await signOut({});
    expect(res.statusCode).toBe(204);
  });
});
