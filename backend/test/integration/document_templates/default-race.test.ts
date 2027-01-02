import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { QUOTE_REQUEST_DOCUMENT_TYPE as DOCUMENT_TYPE } from '@endora-commerce/contracts';

/**
 * `specs/152-compare-pdf-template/` T051 — FR-005: concurrent *Set as default*
 * calls in one scope end with exactly one default, and neither is refused by
 * the unique index — the second waits for the first and replaces it.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const API = '/api/v1/admin/document-templates';

describe('document templates — set-default race (spec 152)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await h.em().getConnection().execute(`delete from document_templates where document_type = ?`, [DOCUMENT_TYPE]);
  });

  afterAll(async () => {
    await h.em().getConnection().execute(`delete from document_templates where document_type = ?`, [DOCUMENT_TYPE]);
    await teardownBackendServer(h);
  });

  it('ends with exactly one default for concurrent set-default calls', async () => {
    const created = await Promise.all(
      [1, 2, 3, 4].map(async (n) => {
        const res = await h.app.inject({
          method: 'POST',
          url: API,
          cookies: ADMIN,
          payload: { documentType: DOCUMENT_TYPE, name: `Race ${n}`, salesChannelId: null, source: { kind: 'built_in' } },
        });
        return (res.json() as { data: { id: string } }).data.id;
      }),
    );
    const results = await Promise.all(
      created.map((id) => h.app.inject({ method: 'POST', url: `${API}/${id}/set-default`, cookies: ADMIN, payload: { expectedVersion: 1 } })),
    );
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    const rows = (await h.em().getConnection().execute(
      `select count(*)::int as n from document_templates where document_type = ? and is_default and sales_channel_id is null`,
      [DOCUMENT_TYPE],
    )) as { n: number }[];
    expect(rows[0]!.n).toBe(1);
  });

  it('a create as default waits for its channel, whatever letter case the channel id is in', async () => {
    const [channel] = await h.em().getConnection().execute<Array<{ id: string }>>(
      `select id::text as id from sales_channels where id::text <> upper(id::text) limit 1`,
    );
    const channelId = channel!.id;
    const other = h.em().fork();
    await other.begin();
    let settled = false;
    let creating: ReturnType<typeof create> | undefined;
    const create = async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: API,
        cookies: ADMIN,
        payload: {
          documentType: DOCUMENT_TYPE,
          name: 'Race spelling',
          salesChannelId: channelId.toUpperCase(),
          source: { kind: 'built_in' },
          setDefault: true,
        },
      });
      settled = true;
      return res;
    };
    try {
      await other.execute('select pg_advisory_xact_lock(hashtext(?))', [`document_templates:${DOCUMENT_TYPE}:${channelId}`]);
      creating = create();
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(settled, 'the create did not wait').toBe(false);
    } finally {
      await other.rollback();
    }
    const res = await creating;
    expect(res.statusCode, res.body).toBe(201);
  });
});
