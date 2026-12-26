import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

/**
 * Issue #3411 — `POST /api/v1/organizations/invitations/inspect` tells the invitation page whether
 * a link can still be redeemed, so a used, expired or revoked one says so on first opening rather
 * than showing a form that will be refused.
 *
 * It answers `{ data: { usable } }` and nothing else, and the same `200 { usable: false }` for a
 * used, expired, revoked or invented token, so it tells a caller nothing it could not learn by
 * submitting the form. The token travels in the body, as on `accept`.
 */
const INSPECT = '/api/v1/organizations/invitations/inspect';
const ACCEPT = '/api/v1/organizations/invitations/accept';
const PROFILE = { password: 'invited-strong-password-12!', firstName: 'Inv', lastName: 'Itee' };
const DAY = 24 * 60 * 60 * 1000;

describe('POST /api/v1/organizations/invitations/inspect', () => {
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

  /** An invitation row with a known raw token, in the given state. */
  async function seeded(state: { expiresAt: Date; consumedAt?: Date; revokedAt?: Date }): Promise<string> {
    const token = `inspect-${randomUUID()}`;
    const id = randomUUID();
    await h.em().execute(
      `insert into "organization_invitations"
         ("id","organization_id","email","organization_role_id","token_hash","expires_at",
          "consumed_at","revoked_at","created_at","updated_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
      [
        id,
        TEST_ORGANIZATION_ID,
        `inspect-${id.slice(0, 8)}@invitations.example`,
        await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, 'member'),
        createHash('sha256').update(token).digest('hex'),
        state.expiresAt,
        state.consumedAt ?? null,
        state.revokedAt ?? null,
      ],
    );
    return token;
  }

  async function inspect(token: unknown) {
    return h.app.inject({ method: 'POST', url: INSPECT, payload: { token } });
  }

  it('answers usable for a pending invitation, and nothing else', async () => {
    const res = await inspect(await invite('inspect-pending@example.com'));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { usable: true } });
  });

  it('answers not usable once the invitation was redeemed', async () => {
    const token = await invite('inspect-redeemed@example.com');
    expect((await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token, ...PROFILE } })).statusCode).toBe(200);
    const res = await inspect(token);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { usable: false } });
  });

  it('answers a used, expired, revoked and invented token alike', async () => {
    const answers = await Promise.all(
      [
        await seeded({ expiresAt: new Date(Date.now() + 7 * DAY), consumedAt: new Date() }),
        await seeded({ expiresAt: new Date(Date.now() - DAY) }),
        await seeded({ expiresAt: new Date(Date.now() + 7 * DAY), revokedAt: new Date() }),
        'no-such-token',
      ].map(async (token) => {
        const res = await inspect(token);
        return { status: res.statusCode, body: res.body };
      }),
    );
    expect(new Set(answers.map((a) => JSON.stringify(a)))).toEqual(
      new Set([JSON.stringify({ status: 200, body: JSON.stringify({ data: { usable: false } }) })]),
    );
  });

  it('refuses a body without a token, as accept does', async () => {
    expect((await h.app.inject({ method: 'POST', url: INSPECT, payload: {} })).statusCode).toBe(400);
    expect((await inspect('x'.repeat(257))).statusCode).toBe(400);
  });

  it('is never stored by a cache on the way', async () => {
    const res = await inspect(await invite('inspect-no-store@example.com'));
    expect(res.headers['cache-control']).toBe('no-store');
    expect((await inspect('no-such-token')).headers['cache-control']).toBe('no-store');
  });

  it('writes nothing to the invitation it reads', async () => {
    const token = await seeded({ expiresAt: new Date(Date.now() + 7 * DAY) });
    const hash = createHash('sha256').update(token).digest('hex');
    const row = async () =>
      (await h.em().execute(
        `select "consumed_at","revoked_at","expires_at","updated_at" from "organization_invitations" where "token_hash" = ?`,
        [hash],
      ))[0];
    const before = await row();
    await inspect(token);
    await inspect(token);
    expect(await row()).toEqual(before);
  });

  it('changes nothing: a usable invitation stays redeemable after being inspected', async () => {
    const token = await invite('inspect-then-accept@example.com');
    await inspect(token);
    await inspect(token);
    expect((await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token, ...PROFILE } })).statusCode).toBe(200);
  });
});

/** The per-address ceiling: 20 inspections per 10 minutes, on a harness with the limiter on. */
describe('POST /api/v1/organizations/invitations/inspect — per-address limit', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const from = (remoteAddress: string) =>
    h.app.inject({ method: 'POST', url: INSPECT, remoteAddress, payload: { token: 'no-such-token' } });

  it('the 21st inspection from one address within the window is 429; another address is unaffected', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i += 1) statuses.push((await from('198.51.100.40')).statusCode);
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(200));
    expect(statuses[20]).toBe(429);
    expect(((await from('198.51.100.40')).json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect((await from('198.51.100.41')).statusCode).toBe(200);
  });
});
