/**
 * Every guard `auth` builds is recognisable as an admin guard when a route is
 * registered, which is what lets the platform refuse an `/api/v1/admin/*`
 * route that carries none (`@endora-commerce/platform/http`'s
 * `AdminRouteWithoutGuardError`).
 */
import { describe, expect, it } from 'vitest';
import { isAdminGuard, type AdminPermissionChecker } from '@endora-commerce/platform/kernel';
import { createRequireAdmin, createRequireAdminAny } from './require-admin.js';

const permissionService: AdminPermissionChecker = {
  hasPermission: async () => true,
  isActiveAdministrator: async () => true,
};

describe('the admin guards are marked', () => {
  it('marks the guard for a permission code and the bare session guard', () => {
    const requireAdmin = createRequireAdmin({ permissionService });
    expect(isAdminGuard(requireAdmin('catalog:read'))).toBe(true);
    expect(isAdminGuard(requireAdmin())).toBe(true);
  });

  it('marks the any-of guard', () => {
    const requireAdminAny = createRequireAdminAny({ permissionService });
    expect(isAdminGuard(requireAdminAny(['customers:read', 'customers:manage']))).toBe(true);
  });

  it('does not take an arbitrary function for one', () => {
    expect(isAdminGuard(async () => {})).toBe(false);
  });
});
