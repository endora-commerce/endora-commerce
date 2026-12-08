import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Signing out ends the session the cookie's token proves, and nothing else.
 *
 * A cookie carries `<sessionId>.<token>`. Sign-out used to take the id from
 * the cookie and end that session without looking at the token, so a cookie
 * naming somebody else's session id ended their session. It now resolves the
 * cookie first: a token that does not match is answered exactly as a sign-out
 * with no cookie is — 204, the cookie cleared — and the session it named
 * stays signed in.
 */
describe('sign-out ends only the session its token proves', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const routes = [
    {
      label: 'administrator',
      url: '/api/v1/auth/admin/logout',
      cookie: ADMIN_SESSION_COOKIE_NAME,
      mint: () => h.sessionService.createSession({ kind: 'admin', adminUserId: randomUUID() }),
    },
    {
      label: 'customer',
      url: '/api/v1/auth/customer/logout',
      cookie: SESSION_COOKIE_NAME,
      mint: () => h.sessionService.createSession({ kind: 'customer', customerAccountId: randomUUID() }),
    },
  ] as const;

  const signOut = (url: string, cookie: string, value: string) =>
    h.app.inject({ method: 'POST', url, cookies: { [cookie]: value } });

  describe.each(routes)('$label sign-out', ({ url, cookie, mint }) => {
    it('with a token that does not match answers 204 and leaves the named session signed in', async () => {
      const { cookieValue, session } = await mint();

      const response = await signOut(url, cookie, `${session.id}.not-the-token`);

      expect(response.statusCode, response.body).toBe(204);
      expect(response.cookies.find((c) => c.name === cookie)?.value ?? '').toBe('');
      expect(await h.sessionService.loadSession(cookieValue)).not.toBeNull();
    });

    it('with a token that does not match leaves the session signed in when its row is not cached', async () => {
      const { cookieValue, session } = await mint();
      await h.redis.del(`session:${session.id}`);

      const response = await signOut(url, cookie, `${session.id}.not-the-token`);

      expect(response.statusCode, response.body).toBe(204);
      expect(await h.sessionService.loadSession(cookieValue)).not.toBeNull();
    });

    it('with a bare session id answers 204 and leaves that session signed in', async () => {
      const { cookieValue, session } = await mint();

      const response = await signOut(url, cookie, `${session.id}.`);

      expect(response.statusCode, response.body).toBe(204);
      expect(await h.sessionService.loadSession(cookieValue)).not.toBeNull();
    });

    it('with the cookie it was given ends that session', async () => {
      const { cookieValue, session } = await mint();
      const bystander = await mint();

      const response = await signOut(url, cookie, cookieValue);

      expect(response.statusCode, response.body).toBe(204);
      expect(await h.sessionService.loadSession(cookieValue)).toBeNull();
      expect(await h.redis.get(`session:${session.id}`)).toBeNull();
      expect(await h.sessionService.loadSession(bystander.cookieValue)).not.toBeNull();
    });

    it('with no cookie answers 204', async () => {
      const response = await h.app.inject({ method: 'POST', url });
      expect(response.statusCode, response.body).toBe(204);
    });
  });
});
