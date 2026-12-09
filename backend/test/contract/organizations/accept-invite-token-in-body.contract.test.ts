import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `POST /api/v1/organizations/invitations/accept` redeems a member invitation
 * whose token travels in the request body, so the token never reaches a
 * request log or a proxy's access log as part of a URL.
 *
 * The path form `POST /api/v1/organizations/invitations/:token/accept` keeps
 * answering for a storefront not yet upgraded; `accept-invite.test.ts` holds it.
 */

interface CustomerAccount {
  email: string;
  organizationRole: { kind: 'administrator' | 'member' | 'custom' };
}

const ACCEPT = '/api/v1/organizations/invitations/accept';
const PROFILE = { password: 'invited-strong-password-12!', firstName: 'Inv', lastName: 'Itee' };

describe('POST /api/v1/organizations/invitations/accept', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function invite(email: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/mine/invitations',
      payload: { email },
      cookies: { b2b_session: 'stub-customer-session' },
    });
    expect(res.statusCode).toBe(201);
    const probe = await h.app.inject({ method: 'GET', url: '/api/v1/_test/latest-invitation-token' });
    return (probe.json() as { token: string }).token;
  }

  it('creates the account from a token sent in the body', async () => {
    const token = await invite('invited-by-body@example.com');
    const res = await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token, ...PROFILE } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { customerAccount: CustomerAccount } };
    expect(body.data.customerAccount.email).toBe('invited-by-body@example.com');
    expect(body.data.customerAccount.organizationRole.kind).toBe('member');
  });

  it('refuses a body without a token as invalid', async () => {
    const res = await h.app.inject({ method: 'POST', url: ACCEPT, payload: PROFILE });
    expect(res.statusCode).toBe(400);
  });

  it('answers an unknown token as the path form does', async () => {
    const byBody = await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token: 'no-such-token', ...PROFILE } });
    const byPath = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/invitations/no-such-token/accept',
      payload: PROFILE,
    });
    expect(byBody.statusCode).toBeGreaterThanOrEqual(400);
    expect(byBody.statusCode).toBe(byPath.statusCode);
    expect((byBody.json() as { error: { code: string } }).error.code).toBe(
      (byPath.json() as { error: { code: string } }).error.code,
    );
  });

  it('redeems a token once, whichever form redeemed it', async () => {
    const token = await invite('invited-once@example.com');
    const first = await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token, ...PROFILE } });
    expect(first.statusCode).toBe(200);
    const again = await h.app.inject({
      method: 'POST',
      url: `/api/v1/organizations/invitations/${token}/accept`,
      payload: PROFILE,
    });
    expect(again.statusCode).toBeGreaterThanOrEqual(400);
  });
});
