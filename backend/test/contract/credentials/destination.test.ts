import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * A credential's endpoint — an LLM Base URL, an SMTP host — is where its
 * secret is sent, so it must be a public address. `localhost` and literal
 * loopback addresses are refused without a network.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

interface ErrorBody {
  error: { code: string; details?: Record<string, unknown> };
}

describe('credentials — an endpoint must be a public address', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = (code: string, typeCode: string, providerCode: string, values: Record<string, unknown>) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/credentials',
      cookies: ADMIN,
      payload: { code, name: code, typeCode, providerCode, values },
    });

  it('refuses an LLM Base URL on the loopback interface', async () => {
    const res = await create('destination-llm', 'llm', 'openai_compatible', {
      apiKey: 'sk-test',
      model: 'llama-3',
      baseUrl: 'http://127.0.0.1:11434/v1',
    });
    expect(res.statusCode).toBe(422);
    expect((res.json() as ErrorBody).error).toMatchObject({
      code: 'OUTBOUND_DESTINATION_NOT_ALLOWED',
      details: { field: 'baseUrl' },
    });
  });

  it('refuses an SMTP host that resolves to the loopback interface', async () => {
    const res = await create('destination-smtp', 'email_adapter', 'smtp', {
      host: 'localhost',
      port: 587,
      username: 'mailer',
      password: 'secret',
    });
    expect(res.statusCode).toBe(422);
    expect((res.json() as ErrorBody).error).toMatchObject({
      code: 'OUTBOUND_DESTINATION_NOT_ALLOWED',
      details: { field: 'host' },
    });
  });

  it('accepts an endpoint that does not resolve yet — the connection checks it again', async () => {
    const res = await create('destination-later', 'email_adapter', 'smtp', {
      host: 'smtp.partner.invalid',
      port: 587,
      username: 'mailer',
      password: 'secret',
    });
    expect(res.statusCode).toBe(201);
  });
});
