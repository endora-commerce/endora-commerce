import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the writes the e-mail admin screens make on this module's own
 * tables are Commands (Constitution XIII): a reusable block's and a reusable
 * template's create, update, content save and removal (`email_block.*`,
 * `email_template.*`), and an e-mail body's save and reset
 * (`transactional_email.content.saved` / `.reset`). Over HTTP each leaves
 * exactly one audit-log entry about what it wrote, naming the operator, with
 * the request's IP address and user agent (`specs/conventions/audit-state.md`
 * §7), and a refused write records nothing.
 *
 * Every block and template code here is this file's own and is removed after
 * each case. The one e-mail body the file writes is put back as it was found,
 * and entries are read only from the moment the case started, so nothing
 * shared is wiped.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const USER_AGENT = 'transactional-emails-writes-command-test';
const BASE = '/api/v1/admin/transactional-emails';
const BLOCK_CODE = 'te2474_block';
const TEMPLATE_CODE = 'te2474_template';
const EMAIL_CODE = 'order_confirmation';
const LANGUAGE = 'en-US';

const tree = (text: string) => ({
  root: { props: {} },
  content: [{ type: 'transactional_emails.EmailText', props: { id: 't1', text, align: 'left' } }],
  zones: {},
});

describe('transactional e-mail writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let startedAt: Date;
  let storedBody: Record<string, unknown> | undefined;

  const bodyWhere =
    'email_id = (select id from transactional_emails where code = ?) and sales_channel_id is null and language = ?';

  beforeAll(async () => {
    h = await setupBackendServer();
    const conn = h.em().getConnection();
    const rows = await conn.execute<Array<{ row: Record<string, unknown> }>>(
      `select to_jsonb(c) as row from transactional_email_contents c where ${bodyWhere}`,
      [EMAIL_CODE, LANGUAGE],
    );
    storedBody = rows[0]?.row;
  });

  beforeEach(() => {
    startedAt = new Date();
  });

  afterEach(async () => {
    const conn = h.em().getConnection();
    await conn.execute(
      'delete from email_block_sales_channels where block_id in (select id from email_blocks where code = ?)',
      [BLOCK_CODE],
    );
    await conn.execute('delete from email_blocks where code = ?', [BLOCK_CODE]);
    await conn.execute(
      'delete from email_template_sales_channels where template_id in (select id from email_templates where code = ?)',
      [TEMPLATE_CODE],
    );
    await conn.execute('delete from email_templates where code = ?', [TEMPLATE_CODE]);
    await conn.execute(`delete from transactional_email_contents where ${bodyWhere}`, [EMAIL_CODE, LANGUAGE]);
    if (storedBody) {
      await conn.execute(
        'insert into transactional_email_contents select * from jsonb_populate_record(null::transactional_email_contents, ?::jsonb)',
        [JSON.stringify(storedBody)],
      );
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function entries(objectType: string, objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(
      AuditLogEntry,
      { objectType, objectId, actedAt: { $gte: startedAt } },
      { orderBy: { actedAt: 'asc', id: 'asc' } },
    );
  }

  function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: ADMIN,
      headers: { 'user-agent': USER_AGENT },
      ...(payload ? { payload } : {}),
    });
  }

  function expectOperatorEntries(rows: AuditLogEntry[]): void {
    for (const row of rows) {
      expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
      expect(row.ipAddress ?? null).not.toBeNull();
      expect(row.userAgent ?? null).toBe(USER_AGENT);
    }
  }

  it.each([
    { kind: 'blocks', objectType: 'email_block', code: BLOCK_CODE },
    { kind: 'templates', objectType: 'email_template', code: TEMPLATE_CODE },
  ])('a reusable $objectType create, update, content save and delete each record one entry', async ({ kind, objectType, code }) => {
    const created = await call('POST', `${BASE}/${kind}`, { code, name: 'Probe', languages: [LANGUAGE] });
    expect(created.statusCode).toBe(200);
    const { id, version } = (created.json() as { data: { id: string; version: number } }).data;

    expect((await call('PATCH', `${BASE}/${kind}/${id}`, { name: 'Probe 2' })).statusCode).toBe(200);
    const put = await call('PUT', `${BASE}/${kind}/${id}/content/${LANGUAGE}`, {
      content: tree('Probe'),
      expectedVersion: version,
    });
    expect(put.statusCode).toBe(200);
    expect((await call('DELETE', `${BASE}/${kind}/${id}`)).statusCode).toBe(204);

    const rows = await entries(objectType, id);
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      [`${objectType}.create`, null, { code, name: 'Probe' }],
      [`${objectType}.update`, null, { code, name: 'Probe 2' }],
      [`${objectType}.set_content`, null, { language: LANGUAGE, version: version + 1 }],
      [`${objectType}.delete`, { code }, null],
    ]);
    expectOperatorEntries(rows);
  });

  it('a refused write (a stale content version, a system block) records nothing', async () => {
    const created = await call('POST', `${BASE}/blocks`, { code: BLOCK_CODE, name: 'Probe', languages: [LANGUAGE] });
    const { id, version } = (created.json() as { data: { id: string; version: number } }).data;
    const stale = await call('PUT', `${BASE}/blocks/${id}/content/${LANGUAGE}`, {
      content: tree('Probe'),
      expectedVersion: version + 5,
    });
    expect(stale.statusCode).toBe(409);
    expect((await entries('email_block', id)).map((r) => r.action)).toEqual(['email_block.create']);

    const blocks = await call('GET', `${BASE}/blocks`);
    const header = (blocks.json() as { data: { items: Array<{ id: string; code: string }> } }).data.items.find(
      (b) => b.code === 'default_email_header',
    );
    expect(header).toBeDefined();
    expect((await call('DELETE', `${BASE}/blocks/${header!.id}`)).statusCode).toBe(409);
    expect(await entries('email_block', header!.id)).toEqual([]);
  });

  it('an e-mail body save and reset each record one entry; a reset with no body records nothing', async () => {
    const url = `${BASE}/${EMAIL_CODE}/content?language=${LANGUAGE}`;
    const saved = await call('PUT', url, { subject: 'Probe subject', content: tree('Probe') });
    expect(saved.statusCode).toBe(200);
    expect((await call('DELETE', url)).statusCode).toBe(200);
    expect((await call('DELETE', url)).statusCode).toBe(200);

    const rows = await entries('transactional_email', EMAIL_CODE);
    const scope = { salesChannelId: null, language: LANGUAGE };
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['transactional_email.content.saved', null, { scope }],
      ['transactional_email.content.reset', null, { scope }],
    ]);
    expectOperatorEntries(rows);
  });
});
