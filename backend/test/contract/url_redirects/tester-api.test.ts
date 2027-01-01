import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  URL_REDIRECT_TEST_ADDRESSES_MAX,
  urlRedirectSimulateResponseSchema,
  urlRedirectTestRunDetailResponseSchema,
  urlRedirectTestRunListResponseSchema,
  urlRedirectTestRunSchema,
  type UrlRedirectTestRun,
} from '@endora-commerce/contracts';
import { AuditLogEntry, hashPassword } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * `specs/213-url-redirects/` T104 (User Story 7; `contracts/admin-api.md` §4; research R-9;
 * reviews 10, 12, 15) — the tester routes against a stub storefront on this machine, set up as the
 * channel's own storefront:
 *
 * - `POST /test-runs/simulate` needs `url_redirects:read`, answers inline, writes no row and
 *   records no audit entry;
 * - `POST /test-runs/live` needs `url_redirects:write`, answers `202` with the run, and leaves an audit entry
 *   as `url_redirect.test_run.create`; `POST /test-runs/:id/cancel` likewise, as
 *   `url_redirect.test_run.cancel`;
 * - the list, a run with its rows, and `results.csv`, every cell of which goes through `csvCell`;
 * - a base address on no allowed host is refused, and so are a second run of one administrator, a
 *   third on the instance and a list over 10 000 addresses;
 * - the basic credentials reach the stub and no route answers them;
 * - writing the channel's storefront address, or the tester's allowed hosts, needs
 *   `settings:write`: `url_redirects:write` alone is refused (review 15).
 *
 * This composition has no queue connection, so a live run is carried out in the process as soon
 * as its Command commits (`TesterService`'s dispatch without a queue).
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';

const READER_ID = randomUUID();
const WRITER_ID = randomUUID();
const WRITER_2_ID = randomUUID();
const READER = { b2b_session: `stub-url-redirects-tester-reader-${READER_ID.slice(0, 8)}` };
const WRITER = { b2b_session: `stub-url-redirects-tester-writer-${WRITER_ID.slice(0, 8)}` };
const WRITER_2 = { b2b_session: `stub-url-redirects-tester-writer-${WRITER_2_ID.slice(0, 8)}` };

describe('url_redirects tester API (213 T104)', () => {
  let h: BackendServerHandle;
  let storefront: Server;
  let origin: string;
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const channelCode = `urt-${tag}`;
  const authorizations: Array<string | undefined> = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  async function role(code: string, permissions: string[], adminUserId: string, email: string): Promise<void> {
    const res = await h.app.inject({ method: 'PUT', url: `/api/v1/admin/admin-roles/${code}`, cookies: ADMIN, payload: { code, name: code, permissions } });
    expect(res.statusCode, res.body).toBe(200);
    const roleId = (res.json() as { data: { id: string } }).data.id;
    const em = h.em();
    em.create(AdminUser, {
      id: adminUserId,
      email,
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Tester',
      lastName: code,
      adminRoleId: roleId,
      status: 'active',
    });
    await em.flush();
  }

  async function setting(code: string, payload: Record<string, unknown>, cookies = ADMIN) {
    return h.app.inject({ method: 'PUT', url: `/api/v1/admin/settings/${encodeURIComponent(code)}/value`, cookies, payload });
  }

  async function until(runId: string, statuses: readonly string[], within = 30_000): Promise<UrlRedirectTestRun> {
    const deadline = Date.now() + within;
    for (;;) {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/test-runs/${runId}`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      const run = urlRedirectTestRunDetailResponseSchema.parse(res.json()).data.run;
      if (statuses.includes(run.status)) return run;
      if (Date.now() > deadline) throw new Error(`run ${runId} is still ${run.status}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const live = (payload: Record<string, unknown>, cookies = WRITER) => h.app.inject({ method: 'POST', url: `${BASE}/test-runs/live`, cookies, payload });

  beforeAll(async () => {
    storefront = createServer((request: IncomingMessage, response) => {
      authorizations.push(request.headers['authorization']);
      const url = new URL(request.url ?? '/', 'http://stub').pathname;
      if (url.startsWith('/slow')) {
        void held.then(() => response.writeHead(200).end('slow'));
        return;
      }
      const redirects: Record<string, string> = {
        [`/old-${tag}`]: `/new-${tag}`,
        '/hyper': '=HYPERLINK("x")',
        '/away': 'https://unlisted.example/landing',
      };
      const location = redirects[url];
      if (location !== undefined) response.writeHead(301, { location }).end();
      else response.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
    });
    await new Promise<void>((resolve) => storefront.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(storefront.address() as AddressInfo).port}`;

    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
       values (?, ?, '{"en-US":"213 tester"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
      [channelId, channelCode],
    );
    for (const [id, cookies] of [
      [READER_ID, READER],
      [WRITER_ID, WRITER],
      [WRITER_2_ID, WRITER_2],
    ] as const) {
      ADMIN_COOKIES[cookies.b2b_session] = { adminUserId: id };
    }
    await role(`urt_reader_${tag}`, ['url_redirects:read'], READER_ID, `urt-reader-${tag}@example.com`);
    await role(`urt_writer_${tag}`, ['url_redirects:read', 'url_redirects:write'], WRITER_ID, `urt-writer-${tag}@example.com`);
    await role(`urt_writer2_${tag}`, ['url_redirects:read', 'url_redirects:write'], WRITER_2_ID, `urt-writer2-${tag}@example.com`);

    const own = await setting('sales_channels.storefront_url', { scope: 'subset', salesChannelCodes: [channelCode], value: `${origin}/en/` });
    expect(own.statusCode, own.body).toBe(200);
    const rule = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source: `/old-${tag}`, target: { kind: 'path', path: `/new-${tag}` } },
    });
    expect(rule.statusCode, rule.body).toBe(201);
  }, 60_000);

  afterAll(async () => {
    release();
    if (h) {
      await setting('url_redirects.tester_basic_auth', { scope: 'all', value: '' });
      await sql(`delete from url_redirect_test_runs where sales_channel_id = ?`, [channelId]);
      await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channelId]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channelId]);
      await sql(`delete from setting_values where sales_channel_id = ?`, [channelId]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      await teardownBackendServer(h);
    }
    for (const cookies of [READER, WRITER, WRITER_2]) delete ADMIN_COOKIES[cookies.b2b_session];
    await new Promise<void>((resolve) => storefront?.close(() => resolve()));
  });

  it('refuses an anonymous caller with 401 and a reader the writes with 403, before reading the body', async () => {
    const runId = randomUUID();
    const probes: Array<['GET' | 'POST', string]> = [
      ['POST', `${BASE}/test-runs/simulate`],
      ['POST', `${BASE}/test-runs/live`],
      ['GET', `${BASE}/test-runs`],
      ['GET', `${BASE}/test-runs/${runId}`],
      ['GET', `${BASE}/test-runs/${runId}/results.csv`],
      ['POST', `${BASE}/test-runs/${runId}/cancel`],
    ];
    for (const [method, url] of probes) {
      const res = await h.app.inject(method === 'POST' ? { method, url, payload: { junk: true } } : { method, url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    for (const url of [`${BASE}/test-runs/live`, `${BASE}/test-runs/${runId}/cancel`]) {
      const res = await h.app.inject({ method: 'POST', url, cookies: READER, payload: { junk: true } });
      expect(res.statusCode, `POST ${url}`).toBe(403);
    }
  });

  it('simulates with the read permission alone, inline, writing nothing and auditing nothing (review 12)', async () => {
    const countRuns = async () => ((await sql('select count(*)::int as n from url_redirect_test_runs')) as Array<{ n: number }>)[0]!.n;
    const runs = await countRuns();
    const audits = await h.em().count(AuditLogEntry, { action: { $like: 'url_redirect.test_run%' } });
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/test-runs/simulate`,
      cookies: READER,
      payload: { channelId, rows: [{ url: `/old-${tag}`, expected: `/NEW-${tag}/` }, { url: `/nothing-${tag}` }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = urlRedirectSimulateResponseSchema.parse(res.json()).data;
    expect(data.rows[0]).toMatchObject({ tier: 'public', firstStatus: 301, hops: 1, finalUrl: `/new-${tag}`, outcome: 'pass' });
    expect(data.rows[1]).toMatchObject({ tier: 'none', hops: 0, outcome: 'no_rule' });
    expect(data.counts).toMatchObject({ total: 2, passed: 1, noRule: 1 });
    expect(await countRuns()).toBe(runs);
    expect(await h.em().count(AuditLogEntry, { action: { $like: 'url_redirect.test_run%' } })).toBe(audits);

    const csv = await h.app.inject({ method: 'POST', url: `${BASE}/test-runs/simulate`, cookies: READER, payload: { channelId, csv: `url\n/old-${tag}\n` } });
    expect(urlRedirectSimulateResponseSchema.parse(csv.json()).data.rows).toHaveLength(1);
  });

  it('refuses a list over 10 000 addresses, and a base address on no allowed host', async () => {
    const rows = Array.from({ length: URL_REDIRECT_TEST_ADDRESSES_MAX + 1 }, (_, i) => ({ url: `/x${i}` }));
    const tooMany = await live({ channelId, baseUrl: origin, rows });
    expect(tooMany.statusCode, tooMany.body).toBe(429);
    expect(tooMany.json().error).toMatchObject({ code: 'URL_REDIRECT_TEST_LIMIT_REACHED', details: { limit: 'addresses' } });
    const simulated = await h.app.inject({ method: 'POST', url: `${BASE}/test-runs/simulate`, cookies: READER, payload: { channelId, rows } });
    expect(simulated.statusCode).toBe(429);

    const elsewhere = await live({ channelId, baseUrl: 'https://not-allowed.example', rows: [{ url: '/a' }] });
    expect(elsewhere.statusCode, elsewhere.body).toBe(422);
    expect(elsewhere.json().error.code).toBe('URL_REDIRECT_TEST_HOST_NOT_ALLOWED');
  });

  it('runs live against the channel’s own storefront with no setup, with an audit entry, and lists the run and its rows', async () => {
    const started = await live({
      channelId,
      baseUrl: `${origin}/whatever`,
      rows: [{ url: `/old-${tag}`, expected: `/new-${tag}` }, { url: '/away' }, { url: `https://old-shop.example.com/old-${tag}?a=1`, expected: '/wrong' }],
    });
    expect(started.statusCode, started.body).toBe(202);
    const run = urlRedirectTestRunSchema.parse(started.json().data);
    expect(run).toMatchObject({ salesChannelId: channelId, baseUrl: origin, baseKind: 'own_origin', total: 3, createdByAdminUserId: WRITER_ID });
    expect(Date.parse(run.expiresAt) - Date.parse(run.createdAt)).toBe(14 * 24 * 60 * 60 * 1000);
    expect(await h.em().count(AuditLogEntry, { action: 'url_redirect.test_run.create', objectId: run.id })).toBe(1);

    const done = await until(run.id, ['completed']);
    expect(done).toMatchObject({ passed: 1, failed: 2, errored: 0 });
    const detail = urlRedirectTestRunDetailResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/test-runs/${run.id}?limit=2`, cookies: READER })).json(),
    ).data;
    expect(detail.results).toHaveLength(2);
    expect(detail.nextOffset).toBe(2);
    expect(detail.results[0]).toMatchObject({
      rowNumber: 1,
      firstStatus: 301,
      hops: 1,
      finalUrl: `${origin}/new-${tag}`,
      finalStatus: 200,
      outcome: 'pass',
      chain: [
        { url: `${origin}/old-${tag}`, status: 301 },
        { url: `${origin}/new-${tag}`, status: 200 },
      ],
    });
    expect(detail.results[1]).toMatchObject({ outcome: 'left_allowed_hosts', finalUrl: 'https://unlisted.example/landing' });
    const rest = urlRedirectTestRunDetailResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/test-runs/${run.id}?offset=2`, cookies: READER })).json(),
    ).data;
    expect(rest.results[0]).toMatchObject({ rowNumber: 3, outcome: 'fail', finalUrl: `${origin}/new-${tag}` });
    expect(rest.nextOffset).toBeNull();

    const list = urlRedirectTestRunListResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/test-runs`, cookies: READER })).json());
    expect(list.data.map((r) => r.id)).toContain(run.id);
  });

  it('writes every cell of results.csv through csvCell (review 10)', async () => {
    const started = await live({ channelId, baseUrl: origin, rows: [{ url: '/hyper' }] });
    expect(started.statusCode, started.body).toBe(202);
    const run = urlRedirectTestRunSchema.parse(started.json().data);
    await until(run.id, ['completed']);
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/test-runs/${run.id}/results.csv`, cookies: READER });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
    const lines = res.body.trimEnd().split('\n');
    expect(lines[0]).toBe('\uFEFFrow,url,expected,first_status,hops,final_url,final_status,outcome,error,chain');
    expect(res.body).toContain('HYPERLINK');
    // No cell of the file starts with a formula lead.
    for (const line of lines.slice(1)) {
      for (const cell of line.split(',')) expect(cell.replace(/^"/, '')).not.toMatch(/^[=+\-@\t\r]/);
    }
  });

  it('sends the basic credentials to the stub and answers them on no route', async () => {
    const saved = await setting('url_redirects.tester_basic_auth', { scope: 'all', value: 'tester:s3cret-213' });
    expect(saved.statusCode, saved.body).toBe(200);
    authorizations.length = 0;
    const started = await live({ channelId, baseUrl: origin, rows: [{ url: `/old-${tag}` }] });
    const run = urlRedirectTestRunSchema.parse(started.json().data);
    await until(run.id, ['completed']);
    const basic = `Basic ${Buffer.from('tester:s3cret-213').toString('base64')}`;
    expect(authorizations).toEqual([basic, basic]);
    for (const url of [`${BASE}/test-runs`, `${BASE}/test-runs/${run.id}`, `${BASE}/test-runs/${run.id}/results.csv`]) {
      const res = await h.app.inject({ method: 'GET', url, cookies: ADMIN });
      expect(res.body).not.toContain('s3cret-213');
      expect(res.body).not.toContain(Buffer.from('tester:s3cret-213').toString('base64'));
    }
    expect(started.body).not.toContain('s3cret-213');
    const rows = await sql(`select * from url_redirect_test_results where run_id = ?`, [run.id]);
    expect(JSON.stringify(rows)).not.toContain('s3cret-213');
    await setting('url_redirects.tester_basic_auth', { scope: 'all', value: '' });
  });

  it('holds one live run per administrator and two on the instance, and cancels a run with an audit entry', async () => {
    const slow = { channelId, baseUrl: origin, rows: [{ url: '/slow-1' }, { url: '/slow-2' }] };
    const first = await live(slow, WRITER);
    expect(first.statusCode, first.body).toBe(202);
    const firstRun = urlRedirectTestRunSchema.parse(first.json().data);

    const again = await live(slow, WRITER);
    expect(again.statusCode, again.body).toBe(429);
    expect(again.json().error).toMatchObject({ code: 'URL_REDIRECT_TEST_LIMIT_REACHED', details: { limit: 'per_administrator' } });

    const second = await live(slow, WRITER_2);
    expect(second.statusCode, second.body).toBe(202);
    const secondRun = urlRedirectTestRunSchema.parse(second.json().data);
    const third = await live(slow, ADMIN);
    expect(third.statusCode, third.body).toBe(429);
    expect(third.json().error).toMatchObject({ code: 'URL_REDIRECT_TEST_LIMIT_REACHED', details: { limit: 'per_instance' } });

    for (const run of [firstRun, secondRun]) {
      const cancelled = await h.app.inject({ method: 'POST', url: `${BASE}/test-runs/${run.id}/cancel`, cookies: WRITER });
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      expect(urlRedirectTestRunSchema.parse(cancelled.json().data).status).toBe('cancelled');
      expect(await h.em().count(AuditLogEntry, { action: 'url_redirect.test_run.cancel', objectId: run.id })).toBe(1);
    }
    release();
    expect((await until(firstRun.id, ['cancelled'])).status).toBe('cancelled');
    // A cancelled run does not hold the limit.
    const after = await live({ channelId, baseUrl: origin, rows: [{ url: `/old-${tag}` }] }, WRITER);
    expect(after.statusCode, after.body).toBe(202);
    await until(urlRedirectTestRunSchema.parse(after.json().data).id, ['completed']);

    const unknown = await h.app.inject({ method: 'POST', url: `${BASE}/test-runs/${randomUUID()}/cancel`, cookies: WRITER });
    expect(unknown.statusCode).toBe(404);
    const malformed = await h.app.inject({ method: 'GET', url: `${BASE}/test-runs/not-a-uuid`, cookies: READER });
    expect(malformed.statusCode).toBe(404);
  }, 60_000);

  it('list, detail, live and cancel answer createdByName', async () => {
    // 213 T160: the author's name beside the id, on every answer that carries a run.
    const name = `Tester urt_writer_${tag}`;
    const started = await live({ channelId, baseUrl: origin, rows: [{ url: `/old-${tag}` }] }, WRITER);
    expect(started.statusCode, started.body).toBe(202);
    const run = urlRedirectTestRunSchema.parse(started.json().data);
    expect(run).toMatchObject({ createdByAdminUserId: WRITER_ID, createdByName: name });

    const detail = urlRedirectTestRunDetailResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}/test-runs/${run.id}`, cookies: READER })).json(),
    ).data;
    expect(detail.run).toMatchObject({ createdByAdminUserId: WRITER_ID, createdByName: name });
    const list = urlRedirectTestRunListResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/test-runs`, cookies: READER })).json());
    expect(list.data.find((r) => r.id === run.id)).toMatchObject({ createdByAdminUserId: WRITER_ID, createdByName: name });

    const cancelled = await h.app.inject({ method: 'POST', url: `${BASE}/test-runs/${run.id}/cancel`, cookies: WRITER });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    // The run may have finished already (the stub answers at once by now); either way the cancel answers the run, named.
    expect(urlRedirectTestRunSchema.parse(cancelled.json().data)).toMatchObject({ createdByAdminUserId: WRITER_ID, createdByName: name });

    // The audit state never carries the name or the e-mail: ids only.
    const entries = await h.em().fork().find(AuditLogEntry, { objectId: run.id });
    expect(entries.length).toBeGreaterThan(0);
    const recorded = JSON.stringify(entries.map((entry) => [entry.stateBefore ?? null, entry.stateAfter ?? null]));
    expect(recorded).not.toContain(name);
    expect(recorded).not.toContain(`urt-writer-${tag}@example.com`);
    await until(run.id, ['completed', 'cancelled']);
  });

  it('lets only settings:write move the own origin or the allowed hosts (review 15)', async () => {
    const own = await setting('sales_channels.storefront_url', { scope: 'subset', salesChannelCodes: [channelCode], value: 'https://elsewhere.example' }, WRITER);
    expect(own.statusCode, own.body).toBe(403);
    const hosts = await setting('url_redirects.tester_allowed_hosts', { scope: 'all', value: 'elsewhere.example' }, WRITER);
    expect(hosts.statusCode, hosts.body).toBe(403);
    const auth = await setting('url_redirects.tester_basic_auth', { scope: 'all', value: 'a:b' }, WRITER);
    expect(auth.statusCode, auth.body).toBe(403);
  });
});
