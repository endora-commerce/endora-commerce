import { describe, expect, it } from 'vitest';
import type { AdminRoleRecord, AdminUserRecord } from '@endora-commerce/contracts';
import { resolveRecipients } from './audience.js';

const SALES = '11111111-1111-4111-8111-111111111111';
const SUPPORT = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';

const at = new Date('2026-12-01T00:00:00.000Z');

function role(id: string, name: string): AdminRoleRecord {
  return { id, code: name.toLowerCase(), name, permissions: [], requiresTwoFactor: false, createdAt: at, updatedAt: at };
}

function admin(id: string, overrides: Partial<AdminUserRecord> = {}): AdminUserRecord {
  return {
    id,
    email: `${id}@example.test`,
    firstName: 'A',
    lastName: id,
    adminRoleId: null,
    status: 'active',
    twoFactorEnabled: false,
    lastLoginAt: null,
    preferredLanguage: null,
    avatarAssetId: null,
    bio: null,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    ...overrides,
  };
}

const roles = [role(SALES, 'Sales'), role(SUPPORT, 'Support')];

describe('resolveRecipients (FR-002, FR-003, research R-5)', () => {
  it('everyone reaches only active, not deleted accounts — with a role or without', () => {
    const result = resolveRecipients(
      [{ kind: 'everyone' }],
      [
        admin('a', { adminRoleId: SALES }),
        admin('b'),
        admin('c', { status: 'inactive' }),
        admin('d', { deletedAt: at }),
      ],
      roles,
    );
    expect(result.recipients.map((r) => r.adminUserId)).toEqual(['a', 'b']);
    expect(result.missingRoleIds).toEqual([]);
  });

  it('roles reach the union of their members, deduplicated', () => {
    const result = resolveRecipients(
      [
        { kind: 'role', refId: SALES },
        { kind: 'role', refId: SUPPORT },
      ],
      [
        admin('a', { adminRoleId: SALES }),
        admin('b', { adminRoleId: SUPPORT }),
        admin('a', { adminRoleId: SALES }),
        admin('x'),
        admin('y', { adminRoleId: GONE }),
      ],
      roles,
    );
    expect(result.recipients.map((r) => r.adminUserId)).toEqual(['a', 'b']);
  });

  it('excludes inactive and deleted members of a selected role', () => {
    const result = resolveRecipients(
      [{ kind: 'role', refId: SALES }],
      [
        admin('a', { adminRoleId: SALES, status: 'inactive' }),
        admin('b', { adminRoleId: SALES, deletedAt: at }),
        admin('c', { adminRoleId: SALES }),
      ],
      roles,
    );
    expect(result.recipients.map((r) => r.adminUserId)).toEqual(['c']);
  });

  it('snapshots each recipient’s role at publication — id and name, null without a role', () => {
    const result = resolveRecipients(
      [{ kind: 'everyone' }],
      [admin('a', { adminRoleId: SALES }), admin('b'), admin('c', { adminRoleId: GONE })],
      roles,
    );
    expect(result.recipients).toEqual([
      { adminUserId: 'a', roleIdAtPublication: SALES, roleNameAtPublication: 'Sales' },
      { adminUserId: 'b', roleIdAtPublication: null, roleNameAtPublication: null },
      { adminUserId: 'c', roleIdAtPublication: GONE, roleNameAtPublication: null },
    ]);
  });

  it('reports a selected role that no longer exists as role_missing', () => {
    const result = resolveRecipients(
      [
        { kind: 'role', refId: SALES },
        { kind: 'role', refId: GONE },
      ],
      [admin('a', { adminRoleId: SALES })],
      roles,
    );
    expect(result.missingRoleIds).toEqual([GONE]);
    expect(result.recipients.map((r) => r.adminUserId)).toEqual(['a']);
  });

  it('an empty audience reaches no one', () => {
    expect(resolveRecipients([], [admin('a')], roles)).toEqual({ recipients: [], missingRoleIds: [] });
  });
});
