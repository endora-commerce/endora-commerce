import { describe, expect, it, vi } from 'vitest';
import type { AdminUserReadPort, AdminUserRecord } from '@endora-commerce/contracts';
import { createAdminNameReader } from './admin-names.js';

/**
 * `specs/213-url-redirects/` T160 (owner ruling: a `degrades-without` edge on `admin_users`) — the
 * administrator names the *Bulk deletions* page and the tester runs show beside an id. Read through
 * `adminUserReadPort.findByIds` once per page, deleted administrators included; with `admin_users`
 * absent nothing is asked and the id stays.
 */

const ADA = '00000000-0000-4000-8000-0000000160a1';
const BOB = '00000000-0000-4000-8000-0000000160a2';
const GONE = '00000000-0000-4000-8000-0000000160a3';
const UNKNOWN = '00000000-0000-4000-8000-0000000160a4';

function record(id: string, overrides: Partial<AdminUserRecord>): AdminUserRecord {
  return {
    id,
    email: `${id.slice(-4)}@example.com`,
    firstName: '',
    lastName: '',
    adminRoleId: null,
    status: 'active',
    twoFactorEnabled: false,
    lastLoginAt: null,
    preferredLanguage: null,
    avatarAssetId: null,
    bio: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    deletedAt: null,
    ...overrides,
  };
}

const ROWS: Record<string, AdminUserRecord> = {
  [ADA]: record(ADA, { firstName: 'Ada', lastName: 'Lovelace' }),
  [BOB]: record(BOB, { email: 'bob@example.com', firstName: ' ', lastName: '' }),
  [GONE]: record(GONE, { firstName: 'Grace', lastName: 'Hopper', deletedAt: new Date('2026-12-01T00:00:00Z') }),
};

function port(): Pick<AdminUserReadPort, 'findByIds'> & { findByIds: ReturnType<typeof vi.fn> } {
  return {
    findByIds: vi.fn(async (ids: readonly string[]) => ids.flatMap((id) => (ROWS[id] === undefined ? [] : [ROWS[id]]))),
  };
}

describe('createAdminNameReader (213 T160)', () => {
  it('names each id First Last, else the e-mail, deleted administrators included', async () => {
    const admins = port();
    const names = await createAdminNameReader({ isPresent: () => true, admins })([ADA, BOB, GONE, UNKNOWN]);
    expect(names.get(ADA)).toBe('Ada Lovelace');
    expect(names.get(BOB)).toBe('bob@example.com');
    expect(names.get(GONE)).toBe('Grace Hopper');
    expect(names.has(UNKNOWN)).toBe(false);
    // The wider read: no `activeOnly`, so an administrator deleted since is still named.
    expect(admins.findByIds).toHaveBeenCalledTimes(1);
    expect(admins.findByIds.mock.calls[0]).toHaveLength(1);
  });

  it('asks admin_users once, with each id once, for a page that repeats ids', async () => {
    const admins = port();
    const names = await createAdminNameReader({ isPresent: () => true, admins })([ADA, BOB, ADA, ADA, BOB]);
    expect(admins.findByIds).toHaveBeenCalledTimes(1);
    expect([...(admins.findByIds.mock.calls[0]![0] as string[])].sort()).toEqual([ADA, BOB].sort());
    expect(names.size).toBe(2);
  });

  it('asks nothing when the page names no administrator', async () => {
    const admins = port();
    const read = createAdminNameReader({ isPresent: () => true, admins });
    expect((await read([])).size).toBe(0);
    expect((await read([null, null] as unknown as string[])).size).toBe(0);
    expect(admins.findByIds).not.toHaveBeenCalled();
  });

  it('answers an empty map and never touches the port while admin_users is absent', async () => {
    const findByIds = vi.fn(() => {
      throw new Error('the port must not be resolved while admin_users is absent');
    });
    const names = await createAdminNameReader({ isPresent: () => false, admins: { findByIds } })([ADA, BOB]);
    expect(names.size).toBe(0);
    expect(findByIds).not.toHaveBeenCalled();
  });

  it('reads presence on every call, so a switch at runtime applies on the next read', async () => {
    const admins = port();
    let present = true;
    const read = createAdminNameReader({ isPresent: () => present, admins });
    expect((await read([ADA])).get(ADA)).toBe('Ada Lovelace');
    present = false;
    expect((await read([ADA])).size).toBe(0);
    present = true;
    expect((await read([ADA])).get(ADA)).toBe('Ada Lovelace');
    expect(admins.findByIds).toHaveBeenCalledTimes(2);
  });

  it('lets a refusal raised while present propagate', async () => {
    const refusal = new Error('MODULE_DISABLED');
    const read = createAdminNameReader({ isPresent: () => true, admins: { findByIds: async () => Promise.reject(refusal) } });
    await expect(read([ADA])).rejects.toBe(refusal);
  });
});
