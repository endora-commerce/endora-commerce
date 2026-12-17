import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Webhook } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the webhook subscription writes are the `webhook.create`,
 * `webhook.update` and `webhook.delete` Commands (Constitution XIII). Over
 * HTTP: each write leaves exactly one audit-log entry, naming the operator,
 * with the state it recorded before the change — never the signing secret —
 * and a refused write changes nothing and records nothing.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/webhooks';
const OBJECT_TYPE = 'webhook';
const TARGET = 'https://receiver.example.com/c2474';

describe('webhook subscription writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  // This file's own webhooks only. Nothing shared is wiped: every assertion
  // below reads audit entries by the id of a webhook this test created.
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    if (created.length > 0) await h.em().fork().nativeDelete(Webhook, { id: { $in: created } });
    await teardownBackendServer(h);
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectType: OBJECT_TYPE, objectId });
  }

  async function create(name: string): Promise<{ id: string; secret: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      cookies: ADMIN,
      payload: { name, url: TARGET, eventTypes: ['order.created.v1'] },
    });
    expect(res.statusCode).toBe(201);
    const data = res.json().data as { id: string; secret: string };
    created.push(data.id);
    return data;
  }

  it('a create, a change and a removal each record one entry naming the operator', async () => {
    const webhook = await create('c2474 webhook write');

    const changed = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${webhook.id}`,
      cookies: ADMIN,
      payload: { name: 'c2474 webhook renamed', status: 'paused', organizationId: TEST_ORGANIZATION_ID },
    });
    expect(changed.statusCode).toBe(200);

    const removed = await h.app.inject({ method: 'DELETE', url: `${URL}/${webhook.id}`, cookies: ADMIN });
    expect(removed.statusCode).toBe(204);

    const rows = await entries(webhook.id);
    expect(rows.map((r) => r.action).sort()).toEqual(['webhook.create', 'webhook.delete', 'webhook.update']);
    for (const row of rows) expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    // A NULL state column is loaded as `undefined`, so a missing state is read as `null`.
    const byAction = (action: string) => {
      const row = rows.find((r) => r.action === action);
      return { stateBefore: row?.stateBefore ?? null, stateAfter: row?.stateAfter ?? null };
    };
    expect(byAction('webhook.create')).toEqual({
      stateBefore: null,
      stateAfter: { name: 'c2474 webhook write', url: TARGET, organizationId: null },
    });
    expect(byAction('webhook.update')).toEqual({
      stateBefore: null,
      stateAfter: { name: 'c2474 webhook renamed', status: 'paused', organizationId: TEST_ORGANIZATION_ID },
    });
    expect(byAction('webhook.delete')).toEqual({
      stateBefore: { name: 'c2474 webhook renamed' },
      stateAfter: null,
    });
    expect(JSON.stringify(rows.map((r) => [r.stateBefore, r.stateAfter]))).not.toContain(webhook.secret);
    expect(await h.em().fork().count(Webhook, { id: webhook.id })).toBe(0);
  });

  it('a change refused for an event type nothing delivers leaves the webhook unchanged and records nothing', async () => {
    const webhook = await create('c2474 webhook refused');

    const refused = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${webhook.id}`,
      cookies: ADMIN,
      payload: { name: 'c2474 never stored', eventTypes: ['c2474.nothing.v1'] },
    });
    expect(refused.statusCode).toBe(422);

    const row = await h.em().fork().findOneOrFail(Webhook, { id: webhook.id });
    expect(row).toMatchObject({ name: 'c2474 webhook refused', eventTypes: ['order.created.v1'] });
    expect((await entries(webhook.id)).map((r) => r.action)).toEqual(['webhook.create']);
  });

  it('#2564 — the entry records the target URL without its query string or fragment; the webhook keeps the full URL', async () => {
    const withQuery = 'https://receiver.example.com/c2564?token=S2564-QUERY&v=1#S2564-FRAGMENT';
    const recorded = 'https://receiver.example.com/c2564';
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      cookies: ADMIN,
      payload: { name: 'c2564 webhook', url: withQuery, eventTypes: ['order.created.v1'] },
    });
    expect(res.statusCode).toBe(201);
    const webhook = res.json().data as { id: string; url: string };
    created.push(webhook.id);
    expect(webhook.url).toBe(withQuery);

    const changedTo = 'https://receiver.example.com/c2564b?token=S2564-CHANGED#S2564-FRAGMENT';
    const changed = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${webhook.id}`,
      cookies: ADMIN,
      payload: { url: changedTo },
    });
    expect(changed.statusCode).toBe(200);

    const rows = await entries(webhook.id);
    expect(rows.map((r) => r.action).sort()).toEqual(['webhook.create', 'webhook.update']);
    const createEntry = rows.find((r) => r.action === 'webhook.create');
    expect(createEntry?.stateAfter ?? null).toEqual({ name: 'c2564 webhook', url: recorded, organizationId: null });
    const states = JSON.stringify(rows.map((r) => [r.stateBefore, r.stateAfter]));
    for (const part of ['S2564-QUERY', 'S2564-CHANGED', 'S2564-FRAGMENT', 'token=']) {
      expect(states).not.toContain(part);
    }

    // The subscription stores, and is delivered to, the full URL.
    const stored = await h.em().fork().findOneOrFail(Webhook, { id: webhook.id });
    expect(stored.url).toBe(changedTo);
  });

  it('#2564 — a target URL with no query string is recorded unchanged', async () => {
    const webhook = await create('c2564 plain');
    const createEntry = (await entries(webhook.id)).find((r) => r.action === 'webhook.create');
    expect((createEntry?.stateAfter as Record<string, unknown> | undefined)?.['url']).toBe(TARGET);
  });

  it('removing a webhook that does not exist answers 404 and records nothing', async () => {
    const id = '00000000-0000-4000-8000-00000c247400';
    const res = await h.app.inject({ method: 'DELETE', url: `${URL}/${id}`, cookies: ADMIN });
    expect(res.statusCode).toBe(404);
    expect(await entries(id)).toEqual([]);
  });
});
