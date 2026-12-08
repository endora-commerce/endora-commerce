import type { SettingsReadPort } from '@endora-commerce/platform/kernel';

/**
 * The operator's inactivity sign-out window for administrators, in minutes.
 * The Admin UI's idle timer and the server's session lifetime read the same
 * setting, so the two agree on when an idle administrator is signed out.
 */
export const ADMIN_IDLE_LOGOUT_SETTING_CODE = 'admin.idle_logout_minutes';

/**
 * The configured window, or `null` when the settings store does not carry the
 * code or carries something that is not a positive number — the caller then
 * applies its default. Read platform-wide (`salesChannelId: null`), through
 * `getMany`, which answers a per-code result where `get` throws.
 */
export async function readAdminIdleMinutes(
  settings: Pick<SettingsReadPort, 'getMany'>,
): Promise<number | null> {
  const row = (await settings.getMany([ADMIN_IDLE_LOGOUT_SETTING_CODE], null)).get(
    ADMIN_IDLE_LOGOUT_SETTING_CODE,
  );
  if (row?.ok !== true) return null;
  const minutes = Number(row.value);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}
