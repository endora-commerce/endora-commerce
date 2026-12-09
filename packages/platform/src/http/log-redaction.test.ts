/**
 * A password never reaches a log line, under any of the names it travels by —
 * and neither does a token a link carries in its path or its query string.
 *
 * `currentPassword` and `newPassword` were missing from the redaction list
 * while `password` was on it, so a handler that logged a change-password body
 * would have written the administrator's current password in clear.
 *
 * The request line is the other half. Fastify writes `req.url` verbatim on
 * every `incoming request` line, so an invitation, a share link, a feed or a
 * signed asset link put its token into every log line of every request that
 * used it. The request serializer masks a path parameter or a query parameter
 * whose name is on the platform's list, plus any name a route declares in
 * `config.logMaskedParameters`.
 *
 * The server builds its own logger and offers no stream to read it back from,
 * so the requests below go through a Fastify instance configured with the same
 * redaction paths and serializers, and its output is read from memory.
 */
import { Writable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import {
  LOG_MASKED_PARAMETERS,
  LOG_REDACT_CENSOR,
  LOG_REDACT_PATHS,
  LOG_SERIALIZERS,
  maskUrlForLog,
} from './log-redaction.js';

const CURRENT = 'the-current-pass-123!';
const NEXT = 'a-new-strong-pass-456!';
const TOKEN = 'Zq8vLr2NnT5wXy7pK0aBcDeF';

function memoryStream(): { stream: Writable; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done): void {
      chunks.push(chunk.toString('utf8'));
      done();
    },
  });
  return { stream, text: () => chunks.join('') };
}

function loggedApp(): { app: FastifyInstance; text: () => string } {
  const { stream, text } = memoryStream();
  const app = Fastify({
    logger: {
      level: 'info',
      redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR },
      serializers: LOG_SERIALIZERS,
      stream,
    },
  });
  return { app, text };
}

/** The `req.url` of every `incoming request` line written. */
function loggedUrls(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { msg?: string; req?: { url?: string } })
    .filter((entry) => entry.msg === 'incoming request')
    .map((entry) => entry.req?.url ?? '');
}

describe('log redaction', () => {
  it.each(['password', 'currentPassword', 'newPassword', 'passwordHash', 'secret'])(
    'censors `%s` on a logged object',
    (field) => {
      const { stream, text } = memoryStream();
      const logger = pino(
        { redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR } },
        stream,
      );
      logger.info({ body: { [field]: CURRENT, firstName: 'Ada' } }, 'request body');
      expect(text()).not.toContain(CURRENT);
      expect(text()).toContain(LOG_REDACT_CENSOR);
      expect(text()).toContain('Ada');
    },
  );

  it.each(['token', 'apiKey', 'clientSecret', 'password', 'currentPassword', 'newPassword'])(
    'censors `%s` one level deeper, inside a nested object',
    (field) => {
      const { stream, text } = memoryStream();
      const logger = pino(
        { redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR } },
        stream,
      );
      logger.info({ body: { credentials: { [field]: CURRENT, label: 'Ada' } } }, 'request body');
      expect(text()).not.toContain(CURRENT);
      expect(text()).toContain('Ada');
    },
  );

  it.each(['token', 'apiKey', 'clientSecret'])('censors `%s` on a logged object', (field) => {
    const { stream, text } = memoryStream();
    const logger = pino(
      { redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR } },
      stream,
    );
    logger.info({ body: { [field]: CURRENT, firstName: 'Ada' } }, 'request body');
    expect(text()).not.toContain(CURRENT);
    expect(text()).toContain('Ada');
  });

  it('keeps both secrets of a self-service password change out of the request log', async () => {
    const { app, text } = loggedApp();
    app.patch('/api/v1/admin/me', async (request) => {
      // The worst case a handler can produce: the whole body in a log line.
      request.log.info({ body: request.body }, 'self-service edit');
      return { data: {} };
    });
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me',
      payload: { firstName: 'Ada', password: NEXT, currentPassword: CURRENT },
    });
    await app.close();
    expect(res.statusCode).toBe(200);

    const logged = text();
    // The request and response lines were written, and the handler's own line.
    expect(logged).toContain('/api/v1/admin/me');
    expect(logged).toContain('self-service edit');
    expect(logged).not.toContain(CURRENT);
    expect(logged).not.toContain(NEXT);
  });
});

describe('request line masking', () => {
  it('masks a token path parameter and keeps the rest of the path', async () => {
    const { app, text } = loggedApp();
    app.get('/api/v1/comparisons/share/:token', async () => ({ data: {} }));
    const res = await app.inject({ method: 'GET', url: `/api/v1/comparisons/share/${TOKEN}` });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(text()).not.toContain(TOKEN);
    expect(loggedUrls(text())).toEqual([`/api/v1/comparisons/share/${LOG_REDACT_CENSOR}`]);
  });

  it('masks a token path parameter followed by more of the path', async () => {
    const { app, text } = loggedApp();
    app.post('/api/v1/organizations/invitations/:token/accept', async () => ({ data: {} }));
    await app.inject({ method: 'POST', url: `/api/v1/organizations/invitations/${TOKEN}/accept`, payload: {} });
    await app.close();
    expect(text()).not.toContain(TOKEN);
    expect(loggedUrls(text())).toEqual([`/api/v1/organizations/invitations/${LOG_REDACT_CENSOR}/accept`]);
  });

  it('masks a percent-encoded token path parameter', async () => {
    const { app, text } = loggedApp();
    app.get('/api/v1/related-payers/invitations/:token', async () => ({ data: {} }));
    await app.inject({ method: 'GET', url: '/api/v1/related-payers/invitations/ab%2Bcd%3D%3Dsecret' });
    await app.close();
    expect(text()).not.toContain('secret');
    expect(loggedUrls(text())).toEqual([`/api/v1/related-payers/invitations/${LOG_REDACT_CENSOR}`]);
  });

  it('masks a token path parameter holding a literal plus sign', async () => {
    const { app, text } = loggedApp();
    app.get('/api/v1/comparisons/share/:token', async () => ({ data: {} }));
    await app.inject({ method: 'GET', url: '/api/v1/comparisons/share/ab+cdSECRETpart' });
    await app.close();
    expect(text()).not.toContain('SECRETpart');
    expect(loggedUrls(text())).toEqual([`/api/v1/comparisons/share/${LOG_REDACT_CENSOR}`]);
  });

  it('masks token-like query parameters and keeps the others readable', async () => {
    const { app, text } = loggedApp();
    app.get('/api/v1/assets/file/:assetId', async () => ({ data: {} }));
    await app.inject({ method: 'GET', url: `/api/v1/assets/file/asset_1?token=${TOKEN}&exp=1700000000&download=1` });
    await app.close();
    expect(text()).not.toContain(TOKEN);
    expect(loggedUrls(text())).toEqual([
      `/api/v1/assets/file/asset_1?token=${LOG_REDACT_CENSOR}&exp=1700000000&download=1`,
    ]);
  });

  it.each(['accessToken', 'access_token', 'refresh_token', 'signature', 'secret', 'apiKey', 'api_key'])(
    'masks the `%s` query parameter by default',
    async (name) => {
      const { app, text } = loggedApp();
      app.get('/api/v1/newsletter/click', async () => ({ data: {} }));
      await app.inject({ method: 'GET', url: `/api/v1/newsletter/click?${name}=${TOKEN}&u=https%3A%2F%2Fshop.example` });
      await app.close();
      expect(text()).not.toContain(TOKEN);
      expect(loggedUrls(text())).toEqual([
        `/api/v1/newsletter/click?${name}=${LOG_REDACT_CENSOR}&u=https%3A%2F%2Fshop.example`,
      ]);
    },
  );

  it('masks the names a route declares, and only on that route', async () => {
    const { app, text } = loggedApp();
    app.get(
      '/api/v1/auth/customer/oauth/:provider/callback',
      { config: { logMaskedParameters: ['code', 'state'] } },
      async () => ({ data: {} }),
    );
    app.get('/api/v1/storefront/blog/tags', async () => ({ data: {} }));
    await app.inject({ method: 'GET', url: `/api/v1/auth/customer/oauth/google/callback?code=${TOKEN}&state=st4te` });
    await app.inject({ method: 'GET', url: '/api/v1/storefront/blog/tags?code=summer' });
    await app.close();
    expect(text()).not.toContain(TOKEN);
    expect(text()).not.toContain('st4te');
    expect(loggedUrls(text())).toEqual([
      `/api/v1/auth/customer/oauth/google/callback?code=${LOG_REDACT_CENSOR}&state=${LOG_REDACT_CENSOR}`,
      '/api/v1/storefront/blog/tags?code=summer',
    ]);
  });

  it('masks a path parameter a route declares under another name', async () => {
    const { app, text } = loggedApp();
    app.get(
      '/api/v1/public/feeds/:feedKey',
      { config: { logMaskedParameters: ['feedKey'] } },
      async () => ({ data: {} }),
    );
    await app.inject({ method: 'GET', url: `/api/v1/public/feeds/${TOKEN}` });
    await app.close();
    expect(text()).not.toContain(TOKEN);
    expect(loggedUrls(text())).toEqual([`/api/v1/public/feeds/${LOG_REDACT_CENSOR}`]);
  });

  it('leaves an ordinary identifier in the path alone', async () => {
    const { app, text } = loggedApp();
    app.get('/api/v1/admin/catalog/products/:id', async () => ({ data: {} }));
    await app.inject({ method: 'GET', url: '/api/v1/admin/catalog/products/prod_42?page=2' });
    await app.close();
    expect(loggedUrls(text())).toEqual(['/api/v1/admin/catalog/products/prod_42?page=2']);
  });

  it('still masks a token query parameter on a path no route matches', async () => {
    const { app, text } = loggedApp();
    // The platform answers an unmatched route with its own envelope
    // (`error-envelope.ts`), which writes no log line of its own; Fastify's
    // default "Route … not found" line is not part of the server's output.
    app.setNotFoundHandler(async (_request, reply) => reply.status(404).send({}));
    await app.inject({ method: 'GET', url: `/api/v1/nowhere?token=${TOKEN}` });
    await app.close();
    expect(text()).not.toContain(TOKEN);
    expect(loggedUrls(text())).toEqual([`/api/v1/nowhere?token=${LOG_REDACT_CENSOR}`]);
  });

  it('keeps the fields Fastify writes on a request line', async () => {
    const { app, text } = loggedApp();
    app.get('/api/v1/ping', async () => ({ ok: true }));
    await app.inject({ method: 'GET', url: '/api/v1/ping' });
    await app.close();
    const line = text()
      .split('\n')
      .filter((l) => l.includes('incoming request'))
      .map((l) => JSON.parse(l) as { req: Record<string, unknown> })[0];
    expect(line?.req).toMatchObject({ method: 'GET', url: '/api/v1/ping', remoteAddress: '127.0.0.1' });
  });
});

describe('maskUrlForLog', () => {
  it('is driven by the declared list, which names the token spellings the routes use', () => {
    expect(LOG_MASKED_PARAMETERS).toContain('*token');
    expect(maskUrlForLog('/x?a=1&token=t&b=2')).toBe(`/x?a=1&token=${LOG_REDACT_CENSOR}&b=2`);
    expect(maskUrlForLog('/x?sessionToken=t')).toBe(`/x?sessionToken=${LOG_REDACT_CENSOR}`);
    expect(maskUrlForLog('/x?code=t')).toBe('/x?code=t');
    expect(maskUrlForLog('/x?code=t', { extra: ['code'] })).toBe(`/x?code=${LOG_REDACT_CENSOR}`);
  });

  it('masks a path segment whose value a masked parameter holds', () => {
    expect(maskUrlForLog('/a/tok123/b?x=1', { params: { token: 'tok123' } })).toBe(
      `/a/${LOG_REDACT_CENSOR}/b?x=1`,
    );
    expect(maskUrlForLog('/a/tok123/b', { params: { id: 'tok123' } })).toBe('/a/tok123/b');
  });

  it('keeps a fragment-free, query-free URL as it is', () => {
    expect(maskUrlForLog('/api/v1/ping')).toBe('/api/v1/ping');
    expect(maskUrlForLog('/api/v1/ping?')).toBe('/api/v1/ping?');
  });
});
