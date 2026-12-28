import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2730 — the refusal to delete an asset in use, and the asset's own detail, name the records
 * using it in the administrator's language: the sentence of the module that owns the record, and the
 * record's name in the same language.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('what uses an asset, in the administrator’s language (issue #2730)', () => {
  let h: BackendServerHandle;
  const assetId = randomUUID();
  const categoryId = randomUUID();
  const templateId = randomUUID();

  async function setAdminLanguage(preferredLanguage: 'en' | 'pl' | null): Promise<void> {
    const res = await h.app.inject({ method: 'PATCH', url: '/api/v1/admin/me/preferred-language', cookies: ADMIN, payload: { preferredLanguage } });
    expect(res.statusCode, res.body).toBe(200);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const db = h.orm.em.getConnection();
    await db.execute(
      `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
       values (?, 'image', 'i2730.jpg', 'image/jpeg', 1024, ?, now(), now())`,
      [assetId, `https://cdn.test/${assetId}.jpg`],
    );
    await db.execute(
      `insert into categories (id, name, slug, main_image_asset_id, created_at, updated_at)
       values (?, '{"en-US":"Screws","pl":"Śruby"}'::jsonb, ?, ?, now(), now())`,
      [categoryId, `i2730-${categoryId.slice(0, 8)}`, assetId],
    );
    await db.execute(
      `insert into cms_templates (id, code, name, content, created_at, updated_at) values (?, ?, 'Landing', ?::jsonb, now(), now())`,
      [templateId, `i2730-${templateId.slice(0, 8)}`, JSON.stringify({ root: {}, content: [{ type: 'cms.Image', props: { assetId } }] })],
    );
  }, 120_000);

  afterAll(async () => {
    await setAdminLanguage(null);
    const db = h.orm.em.getConnection();
    await db.execute('delete from categories where id = ?', [categoryId]);
    await db.execute('delete from cms_templates where id = ?', [templateId]);
    await db.execute('delete from assets where id = ?', [assetId]);
    await teardownBackendServer(h);
  });

  it.each([
    ['en', ['Category "Screws" — main image', 'CMS template "Landing"']],
    ['pl', ['Kategoria „Śruby” — obraz główny', 'Szablon CMS „Landing”']],
  ] as const)('in %s: the refusal and the detail', async (language, sentences) => {
    await setAdminLanguage(language);

    const refused = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/assets/${assetId}`, cookies: ADMIN });
    expect(refused.statusCode, refused.body).toBe(409);
    const { error } = refused.json() as { error: { code: string; details: { path: string; issue: string }[] } };
    expect(error.code).toBe(ERROR_CODES.ASSET_REFERENCED);
    expect(error.details.map((detail) => detail.issue).sort()).toEqual([...sentences].sort());

    const read = await h.app.inject({ method: 'GET', url: `/api/v1/admin/assets/${assetId}`, cookies: ADMIN });
    const { data } = read.json() as { data: { references: Record<string, string>[] } };
    expect(data.references.map((reference) => reference['label']).sort()).toEqual([...sentences].sort());
    for (const reference of data.references) expect(Object.keys(reference).sort()).toEqual(['entityId', 'kind', 'label']);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)(
    'names a record of a switched-off module in words, never by the key of its sentence (%s)',
    async (axis) => {
      const db = h.orm.em.getConnection();
      const usedByTask = randomUUID();
      const taskId = randomUUID();
      const number = `T-2730-${taskId.slice(0, 8)}`;
      await db.execute(
        `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
         values (?, 'image', 'i2730-task.jpg', 'image/jpeg', 1024, ?, now(), now())`,
        [usedByTask, `https://cdn.test/${usedByTask}.jpg`],
      );
      await db.execute(`insert into tasks (id, number, title, created_by_admin_user_id) values (?, ?, 'i2730', ?)`, [
        taskId, number, TEST_ADMIN_ID,
      ]);
      await db.execute(`insert into task_attachments (task_id, asset_id, added_by_admin_user_id) values (?, ?, ?)`, [
        taskId, usedByTask, TEST_ADMIN_ID,
      ]);
      const label = async (): Promise<string | undefined> => {
        const res = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/assets/${usedByTask}`, cookies: ADMIN });
        expect(res.statusCode, res.body).toBe(409);
        return (res.json() as { error: { details: { issue: string }[] } }).error.details[0]?.issue;
      };
      try {
        await setAdminLanguage('pl');
        expect(await label()).toBe(`Zadanie ${number}`);
        await withModuleOff('tasks', axis, async () => {
          expect([`Zadanie ${number}`, `Task ${number}`]).toContain(await label());
        });
      } finally {
        await db.execute('delete from task_attachments where task_id = ?', [taskId]);
        await db.execute('delete from tasks where id = ?', [taskId]);
        await db.execute('delete from assets where id = ?', [usedByTask]);
      }
    },
  );
});
