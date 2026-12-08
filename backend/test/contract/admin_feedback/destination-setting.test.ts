import { ADMIN_FEEDBACK_DEFAULT_RELAY_URL, ADMIN_FEEDBACK_SETTING_CODES } from '@endora-commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/** The feedback relay address must be a public address; blank switches sending off. */

const ADMIN = { b2b_session: 'stub-admin-session' };
const CODE = ADMIN_FEEDBACK_SETTING_CODES.RELAY_URL;

describe('admin_feedback — the relay address must be a public address', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  afterAll(async () => {
    await h.app.inject({ method: 'PUT', url: `/api/v1/admin/settings/${CODE}/value`, cookies: ADMIN, payload: { scope: 'all', value: ADMIN_FEEDBACK_DEFAULT_RELAY_URL } });
    await teardownBackendServer(h);
  });

  const put = (value: string) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/settings/${CODE}/value`, cookies: ADMIN, payload: { scope: 'all', value } });

  it('refuses a loopback address with 422 OUTBOUND_DESTINATION_NOT_ALLOWED', async () => {
    const res = await put('http://localhost:8080');
    expect(res.statusCode).toBe(422);
    expect((res.json() as { error: { code: string; details: unknown } }).error).toMatchObject({
      code: 'OUTBOUND_DESTINATION_NOT_ALLOWED',
      details: { field: CODE },
    });
  });

  it('accepts a blank value', async () => {
    expect((await put('')).statusCode).toBe(200);
  });
});
