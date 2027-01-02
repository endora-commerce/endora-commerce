import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminUser, PromptActionRequest } from '../../helpers/package-entities.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2585 — the dashboard's Recent activity card titles a prompt action with its prompt, read
 * from `prompt_actions`' own table. Everybody with `audit_log:read` reads the same card, so the
 * prompt is shown to the administrator who submitted it; the others see the fixed label.
 */
const FIRST = '00000000-0000-4000-8000-0000000000b1';
const SECOND = '00000000-0000-4000-8000-00000000aa44';
const FIRST_COOKIE = 'stub-admin-session';
const SECOND_COOKIE = 'stub-second-reader-session';
const FIXED = 'prompt action';

describe('a prompt action on the Recent activity card', () => {
  let h: BackendServerHandle;
  const mine = randomUUID();
  const theirs = randomUUID();
  const old = randomUUID();
  const long = `Set the stock of ${'every bolt '.repeat(12)}to 5`;

  async function request(id: string, adminUserId: string, prompt: string, stateAfter: Record<string, unknown>): Promise<void> {
    const em = h.em();
    em.create(PromptActionRequest, { id, adminUserId, prompt, status: 'completed' });
    await em.flush();
    await h.auditLogService.record({
      actorAdminUserId: adminUserId,
      action: 'prompt_action.execute',
      objectType: 'prompt_action_request',
      objectId: id,
      stateAfter,
    });
  }

  async function titles(cookie: string): Promise<{ body: string; mine: string; theirs: string; old: string }> {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit-log/recent-activity?limit=12',
      cookies: { b2b_session: cookie },
    });
    expect(res.statusCode).toBe(200);
    const rows = (res.json() as { data: Array<{ targetId: string; targetDisplayName: string; targetUrl: string | null }> }).data;
    const title = (id: string): string => {
      const row = rows.find((candidate) => candidate.targetId === id);
      expect(row, id).toMatchObject({ targetUrl: null });
      return row!.targetDisplayName;
    };
    return { body: res.body, mine: title(mine), theirs: title(theirs), old: title(old) };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const first = await em.findOneOrFail(AdminUser, { id: FIRST });
    em.create(AdminUser, {
      id: SECOND,
      email: 'second-reader@example.com',
      passwordHash: 'x',
      firstName: 'Second',
      lastName: 'Reader',
      adminRoleId: first.adminRoleId ?? null,
      status: 'active',
    });
    await em.flush();
    ADMIN_COOKIES[SECOND_COOKIE] = { adminUserId: SECOND };

    await request(mine, FIRST, 'Set stock of Bolts to 120', { status: 'completed', operations: 1 });
    await request(theirs, SECOND, long, { status: 'completed', operations: 1 });
    // As an entry was written before issue #2474: with the prompt in it.
    await request(old, FIRST, 'Archive the old screws', { status: 'completed', prompt: 'Archive the old screws' });
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[SECOND_COOKIE];
    await teardownBackendServer(h);
  });

  it('shows each administrator the prompts they submitted, and the fixed label for the rest', async () => {
    const first = await titles(FIRST_COOKIE);
    expect([first.mine, first.old, first.theirs]).toEqual(['Set stock of Bolts to 120', 'Archive the old screws', FIXED]);
    expect(first.body).not.toContain('every bolt');

    const second = await titles(SECOND_COOKIE);
    expect([second.mine, second.old]).toEqual([FIXED, FIXED]);
    expect(second.theirs).toBe(`${long.slice(0, 77)}…`);
    // An old entry still records its prompt; that is not read.
    expect(second.body).not.toMatch(/Bolts|old screws/);
  });

  it('shows the fixed label on every row while prompt_actions is off, and the prompt again after', async () => {
    const off = await withModuleOff('prompt_actions', 'deactivated', () => titles(FIRST_COOKIE));
    expect([off.mine, off.old, off.theirs]).toEqual([FIXED, FIXED, FIXED]);
    expect((await titles(FIRST_COOKIE)).mine).toBe('Set stock of Bolts to 120');
  });
});
