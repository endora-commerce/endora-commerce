import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { resetEmailContents } from '../../helpers/shared-rows.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';

const ADMIN_COOKIE = { b2b_admin_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/transactional-emails';

const tree = (text: string) => ({
  root: { props: {} },
  content: [{ type: 'transactional_emails.EmailText', props: { id: 't1', text, align: 'left' } }],
  zones: {},
});

describe('transactional emails — blocks/templates CRUD + audit (US3)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await resetEmailContents(h.em()); // later files read the stored content (issue #3449)
    await teardownBackendServer(h);
  });

  it('seeds the system default header/footer blocks (not deletable)', async () => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/blocks`, cookies: ADMIN_COOKIE });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { data: { items: Array<{ code: string; isSystem: boolean }> } }).data.items;
    const header = items.find((b) => b.code === 'default_email_header');
    expect(header?.isSystem).toBe(true);
  });

  it('creates, edits content, embeds, and deletes a custom block', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/blocks`,
      cookies: ADMIN_COOKIE,
      payload: { code: 'promo_banner', name: 'Promo banner', languages: ['en-US'] },
    });
    expect(created.statusCode).toBe(200);
    const block = (created.json() as { data: { id: string; version: number } }).data;

    const put = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/blocks/${block.id}/content/en-US`,
      cookies: ADMIN_COOKIE,
      payload: { content: tree('Promo!'), expectedVersion: block.version },
    });
    expect(put.statusCode).toBe(200);

    // Reject a non-email-safe component in a block.
    const unsafe = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/blocks/${block.id}/content/en-US`,
      cookies: ADMIN_COOKIE,
      payload: { content: { root: { props: {} }, content: [{ type: 'Evil', props: {} }] }, expectedVersion: block.version + 1 },
    });
    expect(unsafe.statusCode).toBe(400);

    const del = await h.app.inject({ method: 'DELETE', url: `${BASE}/blocks/${block.id}`, cookies: ADMIN_COOKIE });
    expect(del.statusCode).toBe(204);
  });

  it('creates and deletes a template', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/templates`,
      cookies: ADMIN_COOKIE,
      payload: { code: 'newsletter_shell', name: 'Newsletter shell', languages: ['en-US'] },
    });
    expect(created.statusCode).toBe(200);
    const tpl = (created.json() as { data: { id: string } }).data;
    const del = await h.app.inject({ method: 'DELETE', url: `${BASE}/templates/${tpl.id}`, cookies: ADMIN_COOKIE });
    expect(del.statusCode).toBe(204);
  });

  // Issue #3776 — the server picks a new block's languages from the sales channels, offers them
  // on the detail, and refuses a save in a language it neither holds nor may be written in.
  it.each(['blocks', 'templates'])('starts new %s in the channels’ languages and refuses an unoffered one', async (kind) => {
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${kind}`,
      cookies: ADMIN_COOKIE,
      payload: { code: `langs_3776_${kind}`, name: 'Languages' },
    });
    expect(created.statusCode).toBe(200);
    const detail = (created.json() as { data: { id: string; version: number; languages: string[]; editableLanguages: string[] } }).data;
    expect(detail.languages.length).toBeGreaterThan(0);
    for (const tag of detail.languages) expect(detail.editableLanguages).toContain(tag);

    const refused = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/${kind}/${detail.id}/content/xx-XX`,
      cookies: ADMIN_COOKIE,
      payload: { content: tree('Nope'), expectedVersion: detail.version },
    });
    expect(refused.statusCode).toBe(422);
    expect((refused.json() as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');

    const del = await h.app.inject({ method: 'DELETE', url: `${BASE}/${kind}/${detail.id}`, cookies: ADMIN_COOKIE });
    expect(del.statusCode).toBe(204);
  });

  it('answers the embeds a preview draws, each with the language it is drawn in (#3776)', async () => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/embeds?language=de-DE&fallbackLanguage=en-US`, cookies: ADMIN_COOKIE });
    expect(res.statusCode).toBe(200);
    const footer = (res.json() as { data: { blocks: Record<string, { language: string }> } }).data.blocks['default_email_footer'];
    expect(typeof footer?.language).toBe('string');
  });

  it('records an audit entry when email content is saved (FR-032)', async () => {
    await h.app.inject({
      method: 'PUT',
      url: `${BASE}/order_confirmation/content?language=en-US`,
      cookies: ADMIN_COOKIE,
      payload: { subject: 'Audited subject', content: tree('audited') },
    });
    const entries = await h.em().find(AuditLogEntry, {
      objectType: 'transactional_email',
      objectId: 'order_confirmation',
    });
    expect(entries.some((e) => e.action === 'transactional_email.content.saved')).toBe(true);
  });
});
