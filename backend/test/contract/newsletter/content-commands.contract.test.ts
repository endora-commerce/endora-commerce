import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/newsletter';
const SENTINELS = ['S1395-NAME', 'S1395-DESC', 'S1395-SUBJECT', 'S1395-LABEL', 'S1395-CONTENT'];

function tree(words: string): Record<string, unknown> {
  return {
    root: { props: {} },
    content: [{ type: 'transactional_emails.EmailText', props: { id: 'b', text: words } }],
    zones: {},
  };
}

/**
 * Issue #1395 (#1381 follow-up, Principle XIII) — every operator write to a
 * newsletter tag, custom field, e-mail block, campaign and automation runs a
 * Command, so each stores exactly one audit entry in its own transaction,
 * naming the operator the bus resolved. The entries are names-only (D-288):
 * codes, statuses, versions, counts and `changedFields`, never a name, label,
 * description, subject or content. A refused write stores none.
 */
describe('newsletter content writes are Commands (issue #1395)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const entriesFor = async (objectId: string) =>
    h.em().fork().find(AuditLogEntry, { objectId }, { orderBy: { actedAt: 'asc' } });

  function expectOperatorNamesOnly(entries: AuditLogEntry[]): void {
    for (const entry of entries) expect(entry.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expectNoAuditValues(
      entries.map((entry) => ({ action: entry.action, stateBefore: entry.stateBefore, stateAfter: entry.stateAfter })) as never,
      SENTINELS,
    );
  }

  it('tag create, update and delete store one entry each; a refused delete of an unknown tag stores none', async () => {
    const code = `s1395_tag_${Date.now()}`;
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/tags`,
      cookies: ADMIN,
      payload: { code, name: 'S1395-NAME tag', description: 'S1395-DESC tag' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json().data as { id: string }).id;
    const updated = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/tags/${id}`,
      cookies: ADMIN,
      payload: { name: 'S1395-NAME renamed' },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/tags/${id}`, cookies: ADMIN })).statusCode).toBe(204);
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/tags/${id}`, cookies: ADMIN })).statusCode).toBe(404);

    const entries = await entriesFor(id);
    expect(entries.map((entry) => [entry.action, entry.objectType])).toEqual([
      ['newsletter_tag.create', 'newsletter_tag'],
      ['newsletter_tag.update', 'newsletter_tag'],
      ['newsletter_tag.delete', 'newsletter_tag'],
    ]);
    expect(entries[0]!.stateAfter).toEqual({ code });
    expect(entries[1]!.stateBefore).toEqual({ code });
    expect(entries[1]!.stateAfter).toEqual({ code, changedFields: ['name'] });
    expect(entries[2]!.stateBefore).toEqual({ code });
    expect(entries[2]!.stateAfter ?? null).toBeNull();
    expectOperatorNamesOnly(entries);
  });

  it('custom field create, update and delete store one entry each, naming the key and type', async () => {
    const key = `s1395_field_${Date.now()}`;
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/custom-fields`,
      cookies: ADMIN,
      payload: { key, label: 'S1395-LABEL field', type: 'text' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json().data as { id: string }).id;
    const updated = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/custom-fields/${id}`,
      cookies: ADMIN,
      payload: { label: 'S1395-LABEL renamed' },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/custom-fields/${id}`, cookies: ADMIN })).statusCode).toBe(204);

    const entries = await entriesFor(id);
    expect(entries.map((entry) => entry.action)).toEqual([
      'newsletter_custom_field.create',
      'newsletter_custom_field.update',
      'newsletter_custom_field.delete',
    ]);
    expect(entries[0]!.stateAfter).toEqual({ key, type: 'text' });
    expect(entries[1]!.stateAfter).toEqual({ key, type: 'text', changedFields: ['label'] });
    expect(entries[2]!.stateBefore).toEqual({ key, type: 'text' });
    expectOperatorNamesOnly(entries);
  });

  it('e-mail block create, update and delete store one entry each; a stale update stores none', async () => {
    const code = `s1395_block_${Date.now()}`;
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/blocks`,
      cookies: ADMIN,
      payload: { code, name: 'S1395-NAME block', description: 'S1395-DESC block', content: tree('S1395-CONTENT block') },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json().data as { id: string }).id;
    const stale = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/blocks/${id}`,
      cookies: ADMIN,
      payload: { expectedVersion: 99, name: 'S1395-NAME stale' },
    });
    expect(stale.statusCode, stale.body).toBe(409);
    const updated = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/blocks/${id}`,
      cookies: ADMIN,
      payload: { expectedVersion: 1, description: 'S1395-DESC renamed', content: tree('S1395-CONTENT renamed') },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/blocks/${id}`, cookies: ADMIN })).statusCode).toBe(204);

    const entries = await entriesFor(id);
    expect(entries.map((entry) => entry.action)).toEqual([
      'newsletter_email_block.create',
      'newsletter_email_block.update',
      'newsletter_email_block.delete',
    ]);
    expect(entries[0]!.stateAfter).toEqual({ code, active: true, isSystem: false, version: 1 });
    expect(entries[1]!.stateAfter).toEqual({
      code,
      active: true,
      isSystem: false,
      version: 2,
      changedFields: ['content', 'description'],
    });
    expect(entries[2]!.stateBefore).toEqual({ code, active: true, isSystem: false, version: 2 });
    expectOperatorNamesOnly(entries);
  });

  it('campaign create, update, set group and cancel store one entry each; a stale cancel stores none', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/campaigns`,
      cookies: ADMIN,
      payload: {
        name: 'S1395-NAME campaign',
        subject: 'S1395-SUBJECT campaign',
        language: 'en-US',
        content: tree('S1395-CONTENT campaign'),
        targetType: 'group',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json().data as { id: string }).id;
    const updated = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/campaigns/${id}`,
      cookies: ADMIN,
      payload: { expectedVersion: 1, subject: 'S1395-SUBJECT renamed', trackingEnabled: false },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    const grouped = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/campaigns/${id}/group`,
      cookies: ADMIN,
      payload: { subscriberIds: [] },
    });
    expect(grouped.statusCode, grouped.body).toBe(200);
    const stale = await h.app.inject({
      method: 'POST',
      url: `${BASE}/campaigns/${id}/cancel`,
      cookies: ADMIN,
      payload: { expectedVersion: 1 },
    });
    expect(stale.statusCode, stale.body).toBe(409);
    const cancelled = await h.app.inject({
      method: 'POST',
      url: `${BASE}/campaigns/${id}/cancel`,
      cookies: ADMIN,
      payload: { expectedVersion: 2 },
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);

    const entries = await entriesFor(id);
    expect(entries.map((entry) => [entry.action, entry.objectType])).toEqual([
      ['newsletter_campaign.create', 'newsletter_campaign'],
      ['newsletter_campaign.update', 'newsletter_campaign'],
      ['newsletter_campaign.set_group', 'newsletter_campaign'],
      ['newsletter_campaign.cancel', 'newsletter_campaign'],
    ]);
    expect(entries[0]!.stateAfter).toMatchObject({ status: 'draft', targetType: 'group', version: 1 });
    expect(entries[1]!.stateAfter).toMatchObject({
      trackingEnabled: false,
      version: 2,
      changedFields: ['subject', 'trackingEnabled'],
    });
    expect(entries[2]!.stateBefore).toEqual({ subscriberCount: 0 });
    expect(entries[2]!.stateAfter).toEqual({ subscriberCount: 0 });
    expect(entries[3]!.stateBefore).toMatchObject({ status: 'draft', version: 2 });
    expect(entries[3]!.stateAfter).toMatchObject({ status: 'cancelled', version: 3 });
    expectOperatorNamesOnly(entries);
  });

  it('automation create, update, activate and pause store one entry each; an invalid activation stores none', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/automations`,
      cookies: ADMIN,
      payload: { name: 'S1395-NAME automation', triggerType: 'all', language: 'en-US', steps: [] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json().data as { id: string }).id;
    const invalid = await h.app.inject({
      method: 'POST',
      url: `${BASE}/automations/${id}/activate`,
      cookies: ADMIN,
      payload: { expectedVersion: 1 },
    });
    expect(invalid.statusCode, invalid.body).toBe(422);
    const updated = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/automations/${id}`,
      cookies: ADMIN,
      payload: {
        expectedVersion: 1,
        steps: [{ type: 'send', subject: 'S1395-SUBJECT step', content: tree('S1395-CONTENT step') }],
      },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    const activated = await h.app.inject({
      method: 'POST',
      url: `${BASE}/automations/${id}/activate`,
      cookies: ADMIN,
      payload: { expectedVersion: 2 },
    });
    expect(activated.statusCode, activated.body).toBe(200);
    const paused = await h.app.inject({
      method: 'POST',
      url: `${BASE}/automations/${id}/pause`,
      cookies: ADMIN,
      payload: { expectedVersion: 3 },
    });
    expect(paused.statusCode, paused.body).toBe(200);

    const entries = await entriesFor(id);
    expect(entries.map((entry) => [entry.action, entry.objectType])).toEqual([
      ['newsletter_automation.create', 'newsletter_automation'],
      ['newsletter_automation.update', 'newsletter_automation'],
      ['newsletter_automation.activate', 'newsletter_automation'],
      ['newsletter_automation.pause', 'newsletter_automation'],
    ]);
    expect(entries[0]!.stateAfter).toMatchObject({ status: 'draft', triggerType: 'all', stepCount: 0, version: 1 });
    expect(entries[1]!.stateAfter).toMatchObject({ stepCount: 1, version: 2, changedFields: ['steps'] });
    expect(entries[2]!.stateBefore).toMatchObject({ status: 'draft', version: 2 });
    expect(entries[2]!.stateAfter).toMatchObject({ status: 'active', version: 3 });
    expect(entries[3]!.stateAfter).toMatchObject({ status: 'paused', version: 4 });
    expectOperatorNamesOnly(entries);
  });
});
