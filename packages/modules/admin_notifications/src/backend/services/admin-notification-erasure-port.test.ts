import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountRecord, RewordAdminNotificationsBySubjectInput } from '@endora-commerce/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createAdminNotificationErasurePort } from './admin-notification-port.js';

/** Issue #3915 — the erasure passes of other modules reword entries here, also while this module is off. */
describe('adminNotificationErasurePort', () => {
  const em = {} as EntityManager;
  const input = { subjectType: 'x', subjectId: '1' } as unknown as RewordAdminNotificationsBySubjectInput;
  const port = (account: { anonymizedAt: Date | null } | null) => {
    const rewordBySubjectWithin = vi.fn(async () => 2);
    const findById = vi.fn(async () => account as unknown as CustomerAccountRecord | null);
    return { rewordBySubjectWithin, erasure: createAdminNotificationErasurePort(() => ({ rewordBySubjectWithin }), { findById }) };
  };

  it.each([['an anonymised account', { anonymizedAt: new Date() }], ['an account without a record', null]])(
    'rewords for %s, on the caller’s transaction',
    async (_, account) => {
      const { erasure, rewordBySubjectWithin } = port(account);
      expect(await erasure.rewordForAccountWithin(em, 'a', input)).toBe(2);
      expect(rewordBySubjectWithin).toHaveBeenCalledWith(em, input);
    },
  );

  it('refuses an account that is not anonymised', async () => {
    const { erasure, rewordBySubjectWithin } = port({ anonymizedAt: null });
    await expect(erasure.rewordForAccountWithin(em, 'a', input)).rejects.toThrow(/not anonymised/);
    expect(rewordBySubjectWithin).not.toHaveBeenCalled();
  });
});
