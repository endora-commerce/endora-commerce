import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  urlRedirectBulkResponseSchema,
  type UrlRedirectOperation,
  type UrlRedirectOperationListQuery,
  type UrlRedirectOperationListResponse,
  type UrlRedirectTestResult,
  type UrlRedirectTestRun,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminUser } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T160 (owner ruling) — `url_redirects` declares `admin_users` as
 * `degrades-without` on `adminUserReadPort`: with `admin_users` absent the bulk deletions and the
 * tester runs keep the administrator's id and answer `null` for the name, with no error.
 *
 * The platform axis only: `admin_users` is non-deactivatable, so the operator axis has no off state
 * for it. While it is absent `requireAdmin` refuses every admin route before a handler runs (the
 * permission check reads the administrator's row — `backend/test/integration/audit_logs/
 * detached-from-admin-users.test.ts`), so the degrade is asserted on the services the routes call.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';

interface DeletionsService {
  list(query: UrlRedirectOperationListQuery): Promise<UrlRedirectOperationListResponse>;
}
interface TesterService {
  list(): Promise<UrlRedirectTestRun[]>;
  get(runId: string, page: { offset: number; limit: number }): Promise<{ run: UrlRedirectTestRun; results: UrlRedirectTestResult[] }>;
}

describe('url_redirects administrator names without admin_users (213 T160)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let operationId: string;
  let adminId: string;
  let adminName: string;
  const runId = randomUUID();
  const tag = randomUUID().slice(0, 8);

  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const deletions = (): DeletionsService => h.container.resolve<DeletionsService>('urlRedirectBulkDeletionService');
  const tester = (): TesterService => h.container.resolve<TesterService>('urlRedirectTesterService');

  const operationRow = async (): Promise<UrlRedirectOperation> => {
    const row = (await deletions().list({ limit: 200 })).data.find((entry) => entry.id === operationId);
    expect(row).toBeDefined();
    return row as UrlRedirectOperation;
  };
  const runRows = async (): Promise<UrlRedirectTestRun[]> => {
    const listed = (await tester().list()).find((run) => run.id === runId);
    expect(listed).toBeDefined();
    return [listed as UrlRedirectTestRun, (await tester().get(runId, { offset: 0, limit: 10 })).run];
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source: `/names-off-${tag}`, target: { kind: 'path', path: '/on' } },
    });
    expect(created.statusCode, created.body).toBe(201);
    const ruleId = (created.json() as { data: { id: string } }).data.id;
    const bulk = await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids: [ruleId], action: 'delete' } });
    expect(bulk.statusCode, bulk.body).toBe(200);
    operationId = urlRedirectBulkResponseSchema.parse(bulk.json().data).operationId as string;

    adminId = (await operationRow()).requestedByAdminUserId as string;
    const actor = await h.em().fork().findOneOrFail(AdminUser, { id: adminId });
    const full = `${actor.firstName ?? ''} ${actor.lastName ?? ''}`.trim();
    adminName = full.length > 0 ? full : actor.email;
    await sql(
      `insert into url_redirect_test_runs (id, sales_channel_id, base_url, base_kind, status, total, created_by_admin_user_id, created_at, expires_at)
       values (?, ?, 'https://names.example.com', 'own_origin', 'completed', 0, ?, now(), now() + interval '1 day')`,
      [runId, channelId, adminId],
    );
  }, 60_000);

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_test_runs where id = ?`, [runId]);
      await teardownBackendServer(h);
    }
  });

  it('the services answer ids with null names and no error', async () => {
    await withModuleOff('admin_users', 'platform-unavailable', async () => {
      expect(await operationRow()).toMatchObject({ requestedByAdminUserId: adminId, requestedByName: null });
      for (const run of await runRows()) expect(run).toMatchObject({ createdByAdminUserId: adminId, createdByName: null });
    });
  });

  it('the admin routes refuse 503 naming admin_users', async () => {
    await withModuleOff('admin_users', 'platform-unavailable', async () => {
      for (const url of [`${BASE}/operations`, `${BASE}/test-runs`, `${BASE}/test-runs/${runId}`]) {
        const res = await h.app.inject({ method: 'GET', url, cookies: ADMIN });
        expect(res.statusCode, url).toBe(503);
        const body = res.json() as { error: { code: string; details?: { module?: string } } };
        expect(body.error.code, url).toBe('MODULE_DISABLED');
        expect(body.error.details?.module, url).toBe('admin_users');
      }
    });
  });

  it('names come back once admin_users returns', async () => {
    await withModuleOff('admin_users', 'platform-unavailable', async () => {
      expect((await operationRow()).requestedByName).toBeNull();
    });
    expect(await operationRow()).toMatchObject({ requestedByAdminUserId: adminId, requestedByName: adminName });
    for (const run of await runRows()) expect(run).toMatchObject({ createdByAdminUserId: adminId, createdByName: adminName });
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/operations?limit=200`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as UrlRedirectOperationListResponse).data.find((row) => row.id === operationId)).toMatchObject({ requestedByName: adminName });
  });
});
