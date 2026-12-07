import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  ADMIN_FEEDBACK_DEFAULT_RELAY_URL,
  ADMIN_FEEDBACK_ERROR_CODES,
  ADMIN_FEEDBACK_SETTING_CODES,
  AdminFeedbackRelayPayloadSchema,
  ERROR_CODES,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * `POST /api/v1/admin/feedback` (issue #379), through the composed
 * application: the guard, the validation envelope, the relay setting and what
 * the relay is sent. The relay is a local HTTP server; the loopback address it
 * listens on is allow-listed for the test through `OUTBOUND_ALLOWED_CIDRS`,
 * because a relay address must otherwise be a public one.
 */
const URL = '/api/v1/admin/feedback';
const ADMIN = { b2b_session: 'stub-admin-session' };
const BODY = {
  message: 'The order list forgets my filters.',
  email: 'anna@shop.example',
  phone: '',
  adminUrl: 'https://admin.shop.example',
  language: 'en',
};

describe('POST /api/v1/admin/feedback (issue #379)', () => {
  let h: BackendServerHandle;
  let relay: Server;
  let relayUrl = '';
  const previousAllowList = process.env['OUTBOUND_ALLOWED_CIDRS'];
  let relayAnswer: { status: number; body: string } = { status: 200, body: '{"ok":true}' };
  const relayCalls: Array<{ path: string; body: string }> = [];

  beforeAll(async () => {
    process.env['OUTBOUND_ALLOWED_CIDRS'] = '127.0.0.1/32';
    relay = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        relayCalls.push({ path: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(relayAnswer.status, { 'content-type': 'application/json' });
        res.end(relayAnswer.body);
      });
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}/api/platform-feedback/`;
    h = await setupBackendServer();
    await setRelay(relayUrl);
  });

  afterEach(async () => {
    relayCalls.length = 0;
    relayAnswer = { status: 200, body: '{"ok":true}' };
    await setRelay(relayUrl);
  });

  afterAll(async () => {
    await setRelay(ADMIN_FEEDBACK_DEFAULT_RELAY_URL);
    await teardownBackendServer(h);
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    if (previousAllowList === undefined) delete process.env['OUTBOUND_ALLOWED_CIDRS'];
    else process.env['OUTBOUND_ALLOWED_CIDRS'] = previousAllowList;
  });

  async function setRelay(value: string): Promise<void> {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${ADMIN_FEEDBACK_SETTING_CODES.RELAY_URL}/value`,
      headers: { 'content-type': 'application/json' },
      cookies: ADMIN,
      payload: JSON.stringify({ scope: 'all', value }),
    });
    expect(res.statusCode).toBe(200);
  }

  const send = (payload: unknown, cookies: Record<string, string> | null = ADMIN) =>
    h.app.inject({ method: 'POST', url: URL, ...(cookies ? { cookies } : {}), payload: payload as object });

  it('refuses a caller without a session with 401, before validating', async () => {
    const res = await send({}, null);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe(ERROR_CODES.UNAUTHORIZED);
    expect(relayCalls).toHaveLength(0);
  });

  it('answers 400 VALIDATION_FAILED for an invalid body, and sends nothing', async () => {
    const res = await send({ message: '', email: 'not-an-email' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(relayCalls).toHaveLength(0);
  });

  it('relays the payload to the configured address and answers 204', async () => {
    const res = await send(BODY);
    expect(res.statusCode).toBe(204);
    expect(relayCalls).toHaveLength(1);
    const { path, body } = relayCalls[0]!;
    expect(path).toBe('/api/platform-feedback/');
    const payload = AdminFeedbackRelayPayloadSchema.parse(JSON.parse(body));
    expect(payload).toMatchObject({
      kind: 'admin_feedback',
      message: BODY.message,
      email: BODY.email,
      phone: null,
      language: 'en',
      adminUrl: BODY.adminUrl,
      adminUserId: TEST_ADMIN_ID,
    });
    expect(payload.adminName).not.toBeNull();
  });

  it('answers 503 ADMIN_FEEDBACK_NOT_CONFIGURED while the relay address is empty', async () => {
    await setRelay('');
    const res = await send(BODY);
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe(ADMIN_FEEDBACK_ERROR_CODES.NOT_CONFIGURED);
    expect(res.json().error.message).toBeTruthy();
    expect(relayCalls).toHaveLength(0);
  });

  it('answers 429 RATE_LIMITED when the relay does', async () => {
    relayAnswer = { status: 429, body: '{"error":"rate_limited"}' };
    const res = await send(BODY);
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe(ERROR_CODES.RATE_LIMITED);
  });

  it('answers 502 ADMIN_FEEDBACK_DELIVERY_FAILED when the relay refuses', async () => {
    relayAnswer = { status: 502, body: '{"error":"delivery"}' };
    const res = await send(BODY);
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe(ADMIN_FEEDBACK_ERROR_CODES.DELIVERY_FAILED);
    expect(res.json().error.message).toBeTruthy();
  });
});
