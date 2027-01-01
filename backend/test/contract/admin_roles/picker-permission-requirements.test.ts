import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  missingPermissionRequirements,
  type PermissionCatalogueEntry,
} from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import {
  PICKER_HOSTS,
  SHARED_PICKER_GATES,
  SHARED_PICKER_NAMES,
  pickersRequiringAdvice,
  withDeclaredRequirements,
} from '../../helpers/picker-hosts.js';

/**
 * Issue #177 — a role built from the permission behind one screen plus what
 * the role editor advises for it can use every shared picker not hidden by the
 * screen when the permission is missing. The admin UI tests cover hiding.
 *
 * The advice comes off `GET /api/v1/admin/permissions` — the rows the role
 * editor renders — through `missingPermissionRequirements`, the function the
 * editor calls, applied until it advises nothing. The probe administrator's
 * one role is then rewritten to exactly that set and each picker's list
 * request, as the picker builds it, has to answer 200.
 *
 * The first `describe` proves the picker gates the host table states, from
 * both sides: refused without any of the codes, answered with each one alone.
 * The table's completeness is the unit test of the same name.
 *
 * The role is written straight onto the entity, as the permission-authority
 * files do: the case under test is what a role *holds*, not the role route.
 */

const PROBE_ADMIN_ID = '00000000-0000-4000-8000-0000000177a1';
const PROBE = { cookies: { b2b_session: 'stub-picker-probe-session' } };
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

describe('shared pickers — what a role built from one screen can list (issue #177)', () => {
  let h: BackendServerHandle;
  let roleId: string;
  let catalogue: PermissionCatalogueEntry[];

  async function grant(permissions: readonly string[]): Promise<void> {
    const em = h.em();
    const role = await em.findOneOrFail(AdminRole, { id: roleId });
    role.permissions = [...permissions];
    await em.flush();
  }

  async function status(url: string): Promise<{ statusCode: number; code: string | null }> {
    const res = await h.app.inject({ method: 'GET', url, ...PROBE });
    const body = res.json() as { error?: { code?: string } };
    return { statusCode: res.statusCode, code: body.error?.code ?? null };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const role = em.create(AdminRole, {
      code: 'picker_probe',
      name: 'Picker probe',
      permissions: [],
    });
    await em.persist(role).flush();
    roleId = role.id;
    em.create(AdminUser, {
      id: PROBE_ADMIN_ID,
      email: 'picker-probe@example.com',
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Picker',
      lastName: 'Probe',
      adminRoleId: roleId,
      status: 'active',
    });
    await em.flush();

    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/permissions', ...ADMIN });
    expect(res.statusCode).toBe(200);
    catalogue = (res.json() as { data: PermissionCatalogueEntry[] }).data;
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('each picker is gated as the host table says', () => {
    for (const picker of SHARED_PICKER_NAMES) {
      const gate = SHARED_PICKER_GATES[picker];

      it(`${picker} is refused without ${gate.anyOf.join(' / ')}`, async () => {
        await grant([]);
        expect(await status(gate.probe)).toEqual({ statusCode: 403, code: 'FORBIDDEN' });
      });

      for (const code of gate.anyOf) {
        it(`${picker} lists with '${code}' alone`, async () => {
          await grant([code]);
          expect((await status(gate.probe)).statusCode).toBe(200);
        });
      }
    }
  });

  describe('a screen permission plus its declared requirements', () => {
    for (const host of PICKER_HOSTS) {
      const pickers = pickersRequiringAdvice(host);
      if (pickers.length === 0) continue;
      for (const screen of host.codes) {
        it(`'${screen}' plus its requirements can use every ungated picker in ${host.file}`, async () => {
          const role = withDeclaredRequirements([screen], (held) =>
            missingPermissionRequirements(held, catalogue),
          );
          await grant(role);
          const answers = await Promise.all(
            pickers.map(async (picker) => ({
              picker,
              statusCode: (await status(SHARED_PICKER_GATES[picker].probe)).statusCode,
            })),
          );
          expect(
            answers.filter((answer) => answer.statusCode !== 200),
            `role [${role.join(', ')}]`,
          ).toEqual([]);
        });
      }
    }
  });

  describe('the administrators list answers a read permission (issue #177)', () => {
    it('lists administrators to `admin_users:read` alone', async () => {
      await grant(['admin_users:read']);
      const res = await h.app.inject({
        method: 'GET',
        url: '/api/v1/admin/admin-users?pageSize=20&q=Picker',
        ...PROBE,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { data: Array<{ id: string; firstName: string }> };
      expect(body.data.map((row) => row.id)).toContain(PROBE_ADMIN_ID);
    });

    it('does not let `admin_users:read` create an administrator or read the role catalogue', async () => {
      await grant(['admin_users:read']);
      const created = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/admin-users',
        payload: {
          email: 'picker-probe-created@example.com',
          firstName: 'Not',
          lastName: 'Created',
          password: 'Sufficiently-long-password-1',
        },
        ...PROBE,
      });
      expect(created.statusCode).toBe(403);
      expect((await status('/api/v1/admin/permissions')).statusCode).toBe(403);
    });

    it('still lists administrators to `admin_users:manage` alone', async () => {
      await grant(['admin_users:manage']);
      expect((await status('/api/v1/admin/admin-users?pageSize=20')).statusCode).toBe(200);
    });
  });
});
