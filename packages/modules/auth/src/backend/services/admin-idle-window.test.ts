import { describe, expect, it } from 'vitest';
import type { SettingsReadPort, SettingsReadResult } from '@endora-commerce/platform/kernel';
import { ADMIN_IDLE_LOGOUT_SETTING_CODE, readAdminIdleMinutes } from './admin-idle-window.js';

/**
 * The idle window the server holds an administrator session to is the same
 * setting the Admin UI's idle timer reads. `null` leaves the default to the
 * session service; the cases where it applies are held in
 * `backend/test/integration/auth/session-lifetime.test.ts`.
 */
function settingsAnswering(
  result: SettingsReadResult<unknown> | undefined,
): Pick<SettingsReadPort, 'getMany'> & { calls: Array<[string[], string | null]> } {
  const calls: Array<[string[], string | null]> = [];
  return {
    calls,
    getMany: async (codes, salesChannelId) => {
      calls.push([codes, salesChannelId]);
      return new Map(result === undefined ? [] : [[ADMIN_IDLE_LOGOUT_SETTING_CODE, result]]);
    },
  };
}

describe('readAdminIdleMinutes', () => {
  it('reads the platform-wide value of admin.idle_logout_minutes', async () => {
    const settings = settingsAnswering({ ok: true, value: 10 });
    expect(await readAdminIdleMinutes(settings)).toBe(10);
    expect(settings.calls).toEqual([[['admin.idle_logout_minutes'], null]]);
  });

  it('accepts a numeric string', async () => {
    expect(await readAdminIdleMinutes(settingsAnswering({ ok: true, value: '15' }))).toBe(15);
  });

  it.each([
    ['an unregistered setting', { ok: false, error: 'not_registered' } as const],
    ['a missing result', undefined],
    ['zero', { ok: true, value: 0 } as const],
    ['a negative number', { ok: true, value: -5 } as const],
    ['a non-numeric value', { ok: true, value: 'soon' } as const],
  ])('answers null for %s', async (_label, result) => {
    expect(await readAdminIdleMinutes(settingsAnswering(result))).toBeNull();
  });
});
