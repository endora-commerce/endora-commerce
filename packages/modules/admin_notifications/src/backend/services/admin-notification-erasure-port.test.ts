import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { createAdminNotificationErasurePort } from './admin-notification-port.js';

/** Issue #3915 — the erasure passes of other modules reword entries here, also while this module is off. */
describe('adminNotificationErasurePort', () => {
  const em = {} as EntityManager;
  const input = { subjectType: 'x', subjectId: '1', kind: 'x.y', title: 'gone' };
  const port = (moduleId: string | undefined) => {
    const rewordBySubjectWithin = vi.fn(async () => 2);
    const caller = () => (moduleId === undefined ? undefined : { moduleId, customerAccountId: 'a' });
    return { rewordBySubjectWithin, erasure: createAdminNotificationErasurePort(() => ({ rewordBySubjectWithin }), caller) };
  };

  it('rewords the entries of the module whose pass calls, whatever the input names, on the caller’s transaction', async () => {
    const { erasure, rewordBySubjectWithin } = port('crm');
    expect(await erasure.rewordForAccountWithin(em, { ...input, sourceModuleId: 'returns' } as never)).toBe(2);
    expect(rewordBySubjectWithin).toHaveBeenCalledWith(em, { ...input, sourceModuleId: 'crm' });
  });

  it('refuses a call that no pass made', async () => {
    const { erasure, rewordBySubjectWithin } = port(undefined);
    await expect(erasure.rewordForAccountWithin(em, input as never)).rejects.toThrow(/only within an erasure pass/);
    expect(rewordBySubjectWithin).not.toHaveBeenCalled();
  });
});
