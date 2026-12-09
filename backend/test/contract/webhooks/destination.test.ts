import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * A webhook's target URL must be a public address. `localhost` resolves to the
 * loopback interface without a network, so this file needs no resolver of its
 * own; a host that does not resolve yet is accepted, because the delivery
 * checks it again.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

describe('webhook admin CRUD — the target URL must be a public address', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = (url: string) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/webhooks',
      cookies: ADMIN,
      payload: { name: 'Destination', url, eventTypes: ['order.created.v1'] },
    });

  it.each(['http://localhost:9/hook', 'http://127.0.0.1:9/hook', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/hook'])(
    'refuses %s with 422 OUTBOUND_DESTINATION_NOT_ALLOWED',
    async (url) => {
      const res = await create(url);
      expect(res.statusCode).toBe(422);
      const body = res.json() as ErrorBody;
      expect(body.error.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
      expect(body.error.details).toMatchObject({ field: 'url' });
    },
  );

  it('refuses moving an existing webhook to a loopback target', async () => {
    const created = await create('https://receiver.partner.invalid/hook');
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/webhooks/${id}`,
      cookies: ADMIN,
      payload: { url: 'http://localhost:9/hook' },
    });
    expect(res.statusCode).toBe(422);
    expect((res.json() as ErrorBody).error.code).toBe('OUTBOUND_DESTINATION_NOT_ALLOWED');
  });
});
