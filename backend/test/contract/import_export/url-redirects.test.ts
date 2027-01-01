import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * `specs/213-url-redirects/` T078 — the URL redirects file in the import/export centre. The
 * per-entity gate is the owner's own pair of codes: `url_redirects:read` exports,
 * `url_redirects:write` imports; the centre's any-of gate admits a holder of either one, and each
 * sees the entity with only the direction its code allows. An applied import is listed under
 * `GET /url-redirects/imports` and undone there.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
/** `stub-settings-viewer-session` — given `url_redirects:read` and nothing else below. */
const READER = { b2b_session: 'stub-settings-viewer-session' };
const READER_ID = '00000000-0000-4000-8000-0000000000d1';
/** `stub-content-editor-session` — given `url_redirects:write` and nothing else below. */
const WRITER = { b2b_session: 'stub-content-editor-session' };
const WRITER_ID = '00000000-0000-4000-8000-0000000000d3';

type Entities = { data: { entities: Array<{ name: string; canExport: boolean; canImport: boolean }> } };

describe('Import/Export — url-redirects (213 T078)', () => {
  let h: BackendServerHandle;
  let channelCode: string;
  const tag = randomUUID().slice(0, 8);

  async function grant(adminUserId: string, email: string, code: string, permission: string): Promise<void> {
    const role = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/admin-roles/${code}`,
      cookies: ADMIN,
      payload: { code, name: code, permissions: [permission] },
    });
    expect(role.statusCode, role.body).toBe(200);
    const roleId = (role.json() as { data: { id: string } }).data.id;
    const em = h.em();
    const user = await em.findOne(AdminUser, { id: adminUserId });
    if (user === null) {
      em.create(AdminUser, {
        id: adminUserId,
        email,
        passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
        firstName: 'Redirects',
        lastName: code,
        adminRoleId: roleId,
        status: 'active',
      });
    } else {
      user.adminRoleId = roleId;
    }
    await em.flush();
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    channelCode = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).code;
    await grant(READER_ID, 'url-redirects-file-reader@example.com', 'url_redirects_file_reader', 'url_redirects:read');
    await grant(WRITER_ID, 'url-redirects-file-writer@example.com', 'url_redirects_file_writer', 'url_redirects:write');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const importFile = (csv: string, cookies: Record<string, string>, query = '') =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/import/url-redirects${query}`,
      headers: { 'content-type': 'text/csv' },
      cookies,
      payload: csv,
    });

  it('admits a url_redirects:read holder to the centre, to the export and not to the import', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/import-export/entities', cookies: READER });
    expect(list.statusCode, list.body).toBe(200);
    expect((list.json() as Entities).data.entities).toEqual([expect.objectContaining({ name: 'url-redirects', canExport: true, canImport: false })]);

    const exported = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/url-redirects.csv', cookies: READER });
    expect(exported.statusCode, exported.body).toBe(200);
    expect(exported.headers['content-type']).toContain('text/csv');
    expect(exported.body.split('\n')[0]).toBe('\uFEFFaction,channel,language,match,source,query,applies,status,target_type,target,keep_remainder,enabled,note,origin,id');
    expect(exported.headers['x-export-omitted-not-visible']).toBe('0');

    const imported = await importFile(`source,target_type,target\n/reader-${tag},path,/x\n`, READER);
    expect(imported.statusCode).toBe(403);
    expect(imported.json().error.code).toBe('FORBIDDEN');
  });

  it('admits a url_redirects:write holder to the centre, to the import and not to the export', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/import-export/entities', cookies: WRITER });
    expect(list.statusCode, list.body).toBe(200);
    expect((list.json() as Entities).data.entities).toEqual([expect.objectContaining({ name: 'url-redirects', canExport: false, canImport: true })]);

    const exported = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/url-redirects.csv', cookies: WRITER });
    expect(exported.statusCode).toBe(403);

    const dryRun = await importFile(`source,target_type,target\n/writer-${tag},path,/x\n`, WRITER, '?dryRun=true&fileName=w.csv');
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    expect(dryRun.json().data).toMatchObject({ dryRun: true, summary: { created: 1, refused: 0 } });
    expect(dryRun.json().data.importId).toBeUndefined();
  });

  it('imports a two-column list of old and new addresses, and names the column a bare key needs (issue #3129)', async () => {
    const csv = `source,target\n/two-${tag}/a,/two-${tag}/new\n/two-${tag}/b,SKU-1\n`;
    const checked = await importFile(csv, ADMIN, '?dryRun=true&fileName=two.csv');
    expect(checked.statusCode, checked.body).toBe(200);
    const { summary, rows } = checked.json().data as { summary: Record<string, number>; rows: Array<{ rowNumber: number; code: string; message: string }> };
    expect(summary).toMatchObject({ created: 1, refused: 1 });
    expect(rows).toEqual([expect.objectContaining({ rowNumber: 3, code: 'TARGET_TYPE_REQUIRED' })]);
    for (const word of ['target_type', 'path', 'url', 'product', 'category']) expect(rows[0]?.message).toContain(word);
  });

  it('names the query column for an address whose query does not fit it (issue #3362)', async () => {
    const csv = [
      'source,target,query',
      `/query-${tag}/a.php?id=7,/x,`,
      `/query-${tag}/b,/x,match`,
      `/query-${tag}/c.php?id=7,/x,match`,
    ].join('\n');
    const checked = await importFile(csv, ADMIN, '?dryRun=true&fileName=query.csv');
    expect(checked.statusCode, checked.body).toBe(200);
    const { summary, rows } = checked.json().data as { summary: Record<string, number>; rows: Array<{ rowNumber: number; code: string; message: string }> };
    expect(summary).toMatchObject({ created: 1, refused: 2 });
    expect(rows.map((row) => [row.rowNumber, row.code])).toEqual([
      [2, 'URL_REDIRECT_SOURCE_INVALID'],
      [3, 'URL_REDIRECT_SOURCE_INVALID'],
    ]);
    expect(rows[0]?.message).toContain('Write match in the query column');
    expect(rows[1]?.message).toContain('The query column says match');
  });

  it('applies a file as one import, lists it and undoes it', async () => {
    const csv = [
      'channel,source,target_type,target,status,note',
      `${channelCode},/file-${tag}/a,path,/file-${tag}/new-a,,-old campaign`,
      `${channelCode},/file-${tag}/b,path,/file-${tag}/new-b,308,`,
      `${channelCode},/file-${tag}/c$,path,/file-${tag}/new-c,,`,
    ].join('\n');
    const applied = await importFile(csv, ADMIN, `?fileName=file-${tag}.csv`);
    expect(applied.statusCode, applied.body).toBe(200);
    const report = applied.json().data as {
      imported: number;
      summary: Record<string, number>;
      rows: Array<{ rowNumber: number; outcome: string; code?: string; message?: string }>;
      importId: string;
    };
    expect(report.summary).toMatchObject({ created: 2, refused: 1 });
    expect(report.imported).toBe(2);
    expect(report.rows).toEqual([
      expect.objectContaining({ rowNumber: 4, outcome: 'refused', code: 'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED', message: expect.stringContaining('*') }),
    ]);

    const exported = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/url-redirects.csv', cookies: ADMIN });
    expect(exported.body).toContain(`/file-${tag}/a`);
    // A note beginning with - is written so a spreadsheet shows it as text.
    expect(exported.body).toContain("'-old campaign");

    // This file's rows only: the worker's database keeps other files' rules.
    const lines = exported.body.split('\n');
    const own = [lines[0], ...lines.filter((line) => line.includes(`/file-${tag}/`))].join('\n');
    const reimported = await importFile(own, ADMIN, '?dryRun=true&fileName=again.csv');
    expect(reimported.statusCode, reimported.body).toBe(200);
    expect(reimported.json().data.summary).toEqual({ created: 0, updated: 0, unchanged: 2, deleted: 0, skipped: 0, refused: 0 });

    const imports = await h.app.inject({ method: 'GET', url: '/api/v1/admin/url-redirects/imports', cookies: READER });
    expect(imports.statusCode, imports.body).toBe(200);
    expect((imports.json() as { data: Array<{ id: string; fileName: string; createdCount: number; revertible: boolean }> }).data).toContainEqual(
      expect.objectContaining({ id: report.importId, fileName: `file-${tag}.csv`, createdCount: 2, revertible: true }),
    );

    const refusedRevert = await h.app.inject({ method: 'POST', url: `/api/v1/admin/url-redirects/imports/${report.importId}/revert`, cookies: READER });
    expect(refusedRevert.statusCode).toBe(403);

    const reverted = await h.app.inject({ method: 'POST', url: `/api/v1/admin/url-redirects/imports/${report.importId}/revert`, cookies: WRITER });
    expect(reverted.statusCode, reverted.body).toBe(200);
    expect(reverted.json().data).toEqual({ reverted: 2, conflicts: [] });

    const again = await h.app.inject({ method: 'POST', url: `/api/v1/admin/url-redirects/imports/${report.importId}/revert`, cookies: WRITER });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('URL_REDIRECT_IMPORT_NOT_REVERTIBLE');

    const unknown = await h.app.inject({ method: 'POST', url: `/api/v1/admin/url-redirects/imports/${randomUUID()}/revert`, cookies: WRITER });
    expect(unknown.statusCode).toBe(404);
  });
});
