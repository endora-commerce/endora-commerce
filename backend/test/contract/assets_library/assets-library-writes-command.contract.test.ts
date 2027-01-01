import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { overrideAssetSetting } from '../../helpers/crm-attachment-upload.js';
import { Asset, AssetFolder } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the writes the media library makes on its own tables are
 * Commands (Constitution XIII): an upload, an asset's edit, soft delete,
 * restore, move and move of many (`asset.*`), and a folder's create, edit and
 * delete (`asset_folder.*`). Over HTTP each leaves exactly one audit-log entry
 * about what it wrote, naming the operator, with the request's IP address and
 * user agent (`specs/conventions/audit-state.md` §7). The action names, the
 * objects and the recorded state are the ones written before.
 *
 * Every asset and folder here is this file's own and is removed at the end;
 * entries are read only from the moment the file started.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const USER_AGENT = 'assets-library-writes-command-test';

// A one-pixel PNG.
const TINY_PNG = Buffer.from(
  '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D49444154789C636400010000000500010D0A2DB40000000049454E44AE426082',
  'hex',
);

function multipart(filename: string, bytes: Buffer): { body: Buffer; contentType: string } {
  const boundary = `----assetsLibraryCommand${Date.now()}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\n`),
    Buffer.from(`Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`),
    Buffer.from('Content-Type: image/png\r\n\r\n'),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

describe('assets library writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let startedAt: Date;
  let baseDir: string;
  let restoreBaseDir: (() => Promise<void>) | undefined;
  const assetIds: string[] = [];
  const folderIds: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    baseDir = await mkdtemp(join(tmpdir(), 'assets-library-command-'));
    restoreBaseDir = await overrideAssetSetting(h, 'assets.local.base_dir', baseDir);
    h.assetsLibrary.adapters.invalidate();
    startedAt = new Date();
  });

  afterAll(async () => {
    const em = h.em().fork();
    if (assetIds.length > 0) await em.nativeDelete(Asset, { id: { $in: assetIds } });
    if (folderIds.length > 0) await em.nativeDelete(AssetFolder, { id: { $in: folderIds } });
    await restoreBaseDir?.();
    await teardownBackendServer(h);
    await rm(baseDir, { recursive: true, force: true });
  });

  async function entries(objectType: string, objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(
      AuditLogEntry,
      { objectType, objectId, actedAt: { $gte: startedAt } },
      { orderBy: { actedAt: 'asc', id: 'asc' } },
    );
  }

  function call(method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: ADMIN,
      headers: { 'user-agent': USER_AGENT },
      ...(payload ? { payload } : {}),
    });
  }

  function expectOperatorEntry(row: AuditLogEntry | undefined): void {
    expect(row?.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(row?.ipAddress ?? null).not.toBeNull();
    expect(row?.userAgent ?? null).toBe(USER_AGENT);
  }

  async function createFolder(name: string, parentId: string | null = null): Promise<string> {
    const r = await call('POST', '/api/v1/admin/assets/folders', { parentId, name });
    expect(r.statusCode, r.body).toBe(201);
    const id = (r.json() as { data: { id: string } }).data.id;
    folderIds.push(id);
    return id;
  }

  async function uploadFile(filename: string): Promise<string> {
    const { body, contentType } = multipart(filename, TINY_PNG);
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/assets',
      cookies: ADMIN,
      headers: { 'content-type': contentType, 'user-agent': USER_AGENT },
      payload: body,
    });
    expect(r.statusCode, r.body).toBe(201);
    const id = (r.json() as { data: { id: string } }).data.id;
    assetIds.push(id);
    return id;
  }

  it('an upload, an edit, a move, a soft delete and a restore each record one entry', async () => {
    const folderId = await createFolder(`cmd-2474-${Date.now()}`);
    const id = await uploadFile('cmd-2474.png');

    expect((await call('PATCH', `/api/v1/admin/assets/${id}`, { filename: 'cmd-2474-b.png' })).statusCode).toBe(200);
    expect((await call('POST', `/api/v1/admin/assets/${id}/move`, { folderId })).statusCode).toBe(200);
    expect((await call('DELETE', `/api/v1/admin/assets/${id}`)).statusCode).toBe(200);
    expect((await call('POST', `/api/v1/admin/assets/${id}/restore`)).statusCode).toBe(200);

    const rows = await entries('asset', id);
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['asset.upload', null, { filename: 'cmd-2474.png', kind: 'image', visibility: 'public' }],
      ['asset.update', null, { filename: 'cmd-2474-b.png', visibility: 'public' }],
      ['asset.move', null, { folderId }],
      ['asset.soft_delete', { filename: 'cmd-2474-b.png' }, null],
      ['asset.restore', null, { filename: 'cmd-2474-b.png' }],
    ]);
    for (const row of rows) expectOperatorEntry(row);
  });

  it('a move of many records one entry for the batch, about the target folder', async () => {
    const folderId = await createFolder(`cmd-2474-many-${Date.now()}`);
    const first = await uploadFile('cmd-2474-many-1.png');
    const second = await uploadFile('cmd-2474-many-2.png');

    const moved = await call('POST', '/api/v1/admin/assets/move-many', { assetIds: [first, second], folderId });
    expect(moved.statusCode, moved.body).toBe(200);
    expect((moved.json() as { data: { movedCount: number } }).data.movedCount).toBe(2);

    const rows = await entries('asset', folderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe('asset.move_many');
    expect(rows[0]?.stateAfter).toEqual({ folderId, assetIds: [first, second] });
    expectOperatorEntry(rows[0]);
  });

  it('a folder create, edit and delete each record one entry', async () => {
    const parentId = await createFolder(`cmd-2474-parent-${Date.now()}`);
    const name = `cmd-2474-child-${Date.now()}`;
    const id = await createFolder(name);

    const patched = await call('PATCH', `/api/v1/admin/assets/folders/${id}`, { name: `${name}-b`, parentId });
    expect(patched.statusCode, patched.body).toBe(200);
    const removed = await call('DELETE', `/api/v1/admin/assets/folders/${id}`, { ifNonEmpty: 'moveContentsToParent' });
    expect(removed.statusCode, removed.body).toBe(200);

    const rows = await entries('asset_folder', id);
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      // A folder at the root has been recorded without `parentId`; that is kept.
      ['asset_folder.create', null, { name }],
      ['asset_folder.update', null, { name: `${name}-b`, parentId }],
      ['asset_folder.delete', { name: `${name}-b`, strategy: 'moveContentsToParent', rehomedAssetIds: [] }, null],
    ]);
    for (const row of rows) expectOperatorEntry(row);
    expect(await h.em().fork().count(AssetFolder, { id })).toBe(0);
  });

  it('a refused write records nothing', async () => {
    const id = await createFolder(`cmd-2474-busy-${Date.now()}`);
    await createFolder(`cmd-2474-busy-child-${Date.now()}`, id);
    startedAt = new Date();

    const refused = await call('DELETE', `/api/v1/admin/assets/folders/${id}`, { ifNonEmpty: 'cancel' });
    expect(refused.statusCode).toBe(409);

    expect(await entries('asset_folder', id)).toEqual([]);
  });
});
