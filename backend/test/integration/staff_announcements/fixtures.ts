import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AudienceEntry,
  StaffAnnouncementCreateBody,
  StaffAnnouncementDetail,
} from '@endora-commerce/contracts';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * `specs/212-staff-announcements/` — fixtures shared by the staff_announcements
 * contract and integration files (tasks.md T027a).
 *
 * **The module ships switched off** (FR-022), so every file of Phases 5–11 and
 * 15 calls {@link switchOnStaffAnnouncements} in its setup; otherwise every
 * route answers 503 `MODULE_DISABLED`.
 */

/** The seeded platform administrator — holds `'*'`, so `staff_announcements:manage` too. */
export const ADMIN = { b2b_session: 'stub-admin-session' } as const;

export const MODULE_ID = 'staff_announcements';

/** What the helpers need of a `BackendServerHandle`. */
export interface Harness {
  app: {
    inject: (opts: never) => Promise<{ statusCode: number; body: string; json(): unknown }>;
  };
  em: () => EntityManager;
}

async function inject(
  h: Harness,
  opts: { method: string; url: string; cookies?: Record<string, string>; payload?: unknown },
): Promise<{ statusCode: number; body: string; json(): unknown }> {
  return h.app.inject(opts as never);
}

/** Writes a `staff_announcements.*` setting through the settings API (`scope: all`). */
export async function setSetting(h: Harness, code: string, value: unknown): Promise<void> {
  const res = await inject(h, {
    method: 'PUT',
    url: `/api/v1/admin/settings/${code}/value`,
    cookies: ADMIN,
    payload: { scope: 'all', value },
  });
  if (res.statusCode !== 200) throw new Error(`setting ${code} → ${res.statusCode}: ${res.body}`);
}

/** Waits until the module's effective presence is `present`, or fails after `timeoutMs`. */
async function waitForPresence(present: boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (effectiveState.isPresent(MODULE_ID) !== present) {
    if (Date.now() > deadline) {
      throw new Error(`[staff_announcements] presence did not become ${present} within ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Flips the module's activation the way an operator does — `POST
 * /api/v1/admin/modules/staff_announcements/activation`, the audited door the
 * settings API refuses `staff_announcements.enabled` in favour of
 * (`MODULE_ACTIVATION_PROTECTED`) — and waits for the presence refresh, so the
 * first request after it is answered by the module in that state.
 *
 * Note for the off-state files: the shared harness seeds every module
 * **activated** at boot and reads the operator axis from the database only
 * after an activation write, so a file must not assume the shipped default
 * (off) is what it sees first — it switches explicitly.
 */
async function setActivation(h: Harness, active: boolean): Promise<void> {
  const res = await inject(h, {
    method: 'POST',
    url: `/api/v1/admin/modules/${MODULE_ID}/activation`,
    cookies: ADMIN,
    payload: { active },
  });
  if (res.statusCode !== 200) throw new Error(`activation ${MODULE_ID}=${active} → ${res.statusCode}: ${res.body}`);
  await waitForPresence(active);
}

/** Switches the module on (it ships off, FR-022). */
export async function switchOnStaffAnnouncements(h: Harness): Promise<void> {
  await setActivation(h, true);
}

/** The reverse of {@link switchOnStaffAnnouncements}: back to the shipped default. */
export async function switchOffStaffAnnouncements(h: Harness): Promise<void> {
  await setActivation(h, false);
}

/** A role holding exactly `permissions`. */
export async function makeRole(
  h: Harness,
  permissions: readonly string[],
  name = `Staff announcements ${randomUUID().slice(0, 8)}`,
): Promise<{ id: string; name: string }> {
  const em = h.em();
  const role = em.create(AdminRole, {
    code: `sa_${randomUUID().slice(0, 8)}`,
    name,
    permissions: [...permissions],
  } as never);
  await em.persist(role).flush();
  return { id: (role as { id: string }).id, name };
}

/**
 * An administrator signed in through a stub session cookie — with `roleId`, or
 * none; `active` unless told otherwise, and soft-deleted with `deleted: true`.
 * `undo` forgets the cookie.
 */
export async function makeAdmin(
  h: Harness,
  options: {
    roleId?: string | null;
    status?: 'active' | 'inactive';
    deleted?: boolean;
    firstName?: string;
    lastName?: string;
  } = {},
): Promise<{ adminUserId: string; cookies: { b2b_session: string }; undo: () => void }> {
  const em = h.em();
  const slug = randomUUID().slice(0, 8);
  const admin = em.create(AdminUser, {
    email: `sa-${slug}@example.test`,
    passwordHash: 'x'.repeat(60),
    adminRoleId: options.roleId ?? null,
    firstName: options.firstName ?? 'Staff',
    lastName: options.lastName ?? slug,
    status: options.status ?? 'active',
    ...(options.deleted ? { deletedAt: new Date() } : {}),
  } as never);
  await em.persist(admin).flush();
  const adminUserId = (admin as { id: string }).id;
  const cookie = `stub-staff-announcements-${slug}`;
  ADMIN_COOKIES[cookie] = { adminUserId };
  return { adminUserId, cookies: { b2b_session: cookie }, undo: () => delete ADMIN_COOKIES[cookie] };
}

/**
 * Creates a draft and publishes it through the management API, as `cookies`
 * (the platform administrator by default). Title and body default to complete
 * values; `audience` is required. Answers the published detail.
 */
export async function publish(
  h: Harness,
  input: Omit<StaffAnnouncementCreateBody, 'audience'> & { audience: AudienceEntry[] },
  cookies: Record<string, string> = ADMIN,
): Promise<StaffAnnouncementDetail> {
  const created = await inject(h, {
    method: 'POST',
    url: '/api/v1/admin/staff-announcements',
    cookies,
    payload: { title: 'Announcement', body: 'Please read this.', ...input },
  });
  expect(created.statusCode, created.body).toBe(201);
  const draft = created.json() as StaffAnnouncementDetail;
  const published = await inject(h, {
    method: 'POST',
    url: `/api/v1/admin/staff-announcements/${draft.id}/publish`,
    cookies,
    payload: { expectedVersion: draft.version },
  });
  expect(published.statusCode, published.body).toBe(200);
  return published.json() as StaffAnnouncementDetail;
}
