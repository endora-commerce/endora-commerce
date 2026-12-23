import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { MissingTenantContextError, type TenantContext } from '@endora-commerce/platform/tenancy';
import { createQuoteVisibility, quoteInScope, quoteVisibilitySql, quoteVisibilityWhere } from './quote-visibility.js';

/** `specs/222-quote-request-visibility/` — who is narrowed, by what, and that nothing fails open. */
const ME = '00000000-0000-4000-8000-000000022001';
const COLLEAGUE = '00000000-0000-4000-8000-000000022002';
const MY_ORG = '00000000-0000-4000-8000-0000000220a1';
const OTHER_ORG = '00000000-0000-4000-8000-0000000220a2';

/** What the ambient context answers; the read of it is injected. */
let ambient: TenantContext | undefined;

const HIDDEN = { organizationId: OTHER_ORG, createdByAdminUserId: COLLEAGUE, assignedAdminUserId: COLLEAGUE };
const SCOPE = { adminUserId: ME, organizationIds: [MY_ORG] };

function rig(options: { setting?: unknown; permissions?: string[] | Error; assigned?: string[] } = {}) {
  const permissions = options.permissions ?? ['rfqs:handle'];
  const deps = {
    settings: {
      // As the settings service does: the stored value goes through the reader's schema.
      get: vi.fn(async (_code: string, _channel: string | null, schema: z.ZodType) => schema.parse(options.setting ?? 'own')),
    },
    permissions: {
      hasPermission: vi.fn(async (_id: string, code: string) => {
        if (permissions instanceof Error) throw permissions;
        return permissions.includes('*') || permissions.includes(code);
      }),
      listPermissions: vi.fn(async () => (permissions instanceof Error ? [] : permissions)),
    },
    salesRepAssignment: { listAssignedOrganizationIds: vi.fn(async () => options.assigned ?? [MY_ORG]) },
  };
  return { visibility: createQuoteVisibility({ ...deps, context: () => ambient } as never), deps };
}

const as = (context: Partial<TenantContext>) => async <T>(fn: () => Promise<T>): Promise<T> => {
  ambient = { mode: 'all', actor: { kind: 'admin', id: ME }, ...context } as TenantContext;
  try {
    return await fn();
  } finally {
    ambient = undefined;
  }
};
const asMe = as({});

describe('the rule itself', () => {
  it.each([
    ['raised by the administrator', { ...HIDDEN, createdByAdminUserId: ME }, true],
    ['assigned to the administrator', { ...HIDDEN, assignedAdminUserId: ME }, true],
    ['of an Organization assigned to the administrator', { ...HIDDEN, organizationId: MY_ORG }, true],
    ['of a colleague and another Organization', HIDDEN, false],
    ['raised by a customer, with no assignee, of another Organization', { organizationId: OTHER_ORG, createdByAdminUserId: null, assignedAdminUserId: null }, false],
  ])('a quote %s → %s', (_label, quote, expected) => {
    expect(quoteInScope(SCOPE, quote)).toBe(expected);
    expect(quoteInScope(null, quote)).toBe(true);
  });

  it('is stated the same way for MikroORM and for SQL, and leaves out an empty Organization list', () => {
    expect(quoteVisibilityWhere(SCOPE)).toEqual({
      $or: [{ createdByAdminUserId: ME }, { assignedAdminUserId: ME }, { organizationId: { $in: [MY_ORG] } }],
    });
    expect(quoteVisibilitySql(SCOPE)).toEqual({
      sql: '("created_by_admin_user_id" = ? or "assigned_admin_user_id" = ? or "organization_id" in (?))',
      params: [ME, ME, MY_ORG],
    });
    const nowhere = { adminUserId: ME, organizationIds: [] };
    expect(quoteVisibilityWhere(nowhere)).toEqual({ $or: [{ createdByAdminUserId: ME }, { assignedAdminUserId: ME }] });
    expect(quoteVisibilitySql(nowhere)).toEqual({
      sql: '("created_by_admin_user_id" = ? or "assigned_admin_user_id" = ?)',
      params: [ME, ME],
    });
    expect(quoteVisibilityWhere(null)).toBeNull();
    expect(quoteVisibilitySql(null)).toBeNull();
  });
});

describe('who it narrows', () => {
  it('an administrator without rfqs:see_all, a sales representative’s reach included', async () => {
    const { visibility } = rig();
    expect(await asMe(() => visibility.current())).toEqual(SCOPE);
    expect(await as({ mode: 'allowed-set', allowedOrganizationIds: [OTHER_ORG] })(() => visibility.sees(HIDDEN))).toBe(false);
  });

  it.each([['rfqs:see_all'], ['*']])('not a holder of %s', async (code) => {
    const { visibility } = rig({ permissions: ['rfqs:handle', code] });
    expect(await asMe(() => visibility.sees(HIDDEN))).toBe(true);
  });

  it('nobody while the setting is everyone, asking neither permission nor assignment', async () => {
    const { visibility, deps } = rig({ setting: 'everyone' });
    expect(await asMe(() => visibility.sees(HIDDEN))).toBe(true);
    expect(await visibility.seenBy(ME, HIDDEN)).toBe(true);
    expect(deps.permissions.hasPermission).not.toHaveBeenCalled();
    expect(deps.salesRepAssignment.listAssignedOrganizationIds).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<TenantContext>]>([
    ['the system', { mode: 'system', actor: { kind: 'system' } }],
    ['a customer', { mode: 'single-org', organizationId: OTHER_ORG, actor: { kind: 'customer', id: ME } }],
    ['an API key', { mode: 'all', actor: { kind: 'api_key', id: ME } }],
  ])('not %s', async (_label, context) => {
    const { visibility, deps } = rig();
    expect(await as(context)(() => visibility.sees(HIDDEN))).toBe(true);
    expect(deps.settings.get).not.toHaveBeenCalled();
  });

  it('an administrator a system scope acts for, as in their own request', async () => {
    const { visibility } = rig();
    const actingFor = as({ mode: 'system', actor: { kind: 'admin', id: ME } });
    expect(await actingFor(() => visibility.sees(HIDDEN))).toBe(false);
    expect(await actingFor(() => visibility.sees({ ...HIDDEN, createdByAdminUserId: ME }))).toBe(true);
  });

  it('a named administrator is judged by their own permission and assignments, whoever asks', async () => {
    const { visibility, deps } = rig();
    expect(await visibility.seenBy(COLLEAGUE, { ...HIDDEN, organizationId: OTHER_ORG })).toBe(true);
    expect(await visibility.seenBy(ME, HIDDEN)).toBe(false);
    expect(deps.salesRepAssignment.listAssignedOrganizationIds).toHaveBeenLastCalledWith(ME);
  });
});

describe('it never fails open', () => {
  it('no tenant context throws', async () => {
    await expect(rig().visibility.current()).rejects.toThrow(MissingTenantContextError);
  });
  it('a stored value outside the enum throws', async () => {
    await expect(asMe(() => rig({ setting: 'nobody' }).visibility.sees(HIDDEN))).rejects.toThrow();
  });
  it('an unreadable permission throws', async () => {
    const failure = new Error('permissions unavailable');
    await expect(asMe(() => rig({ permissions: failure }).visibility.sees(HIDDEN))).rejects.toBe(failure);
  });
  it('an administrator with no id throws', async () => {
    await expect(as({ actor: { kind: 'admin' } })(() => rig().visibility.current())).rejects.toThrow(/no id/);
  });
});
