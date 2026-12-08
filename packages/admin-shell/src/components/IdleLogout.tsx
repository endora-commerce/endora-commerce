import { useEffect } from 'react';
import { apiClient, useAuth } from '@endora-commerce/admin-kit/lib';

/**
 * Signs the admin out of the Admin UI after a configurable period of
 * inactivity. The timeout (in minutes) is the `admin.idle_logout_minutes`
 * setting (Settings module, General group; default 60). Pure side-effect
 * component — renders nothing and only runs while authenticated.
 *
 * The value arrives on the session (`GET /api/v1/admin/me`,
 * `idleLogoutMinutes`), which every signed-in administrator can read. It is
 * deliberately **not** read from `/api/v1/admin/settings/:code`: that endpoint
 * requires `settings:read`, so an administrator whose role lacks it got a 403
 * on every sign-in and was held to the default below whatever the operator had
 * configured.
 *
 * The timer re-arms on any user activity, so the logout fires only after a
 * continuous idle stretch. A backgrounded tab re-arms on refocus so a stale
 * timer can't fire the moment the operator returns.
 *
 * The server ends an idle administrator session on the same window, and it
 * sees only requests. So an administrator working in the page without the page
 * making requests — typing a long text, say — would be signed out by the
 * server while this timer still counts them as active. Activity therefore also
 * tells the server, by reading the session (`GET /api/v1/admin/me`), at most
 * once per {@link keepaliveIntervalMs}. Its answer is not used: a 401 reaches
 * the auth context through the API client's unauthorised listener, which is
 * the sign-out the server already made.
 */
/**
 * Applied only when the session carries no usable value: a backend older than
 * the `idleLogoutMinutes` field omits it, and a current one answers `null`
 * when the setting cannot be resolved.
 */
const DEFAULT_IDLE_MINUTES = 60;
/** The longest gap between two keepalive requests while the administrator is active. */
const MAX_KEEPALIVE_MS = 5 * 60_000;

/**
 * Five minutes, or half the idle window when that is shorter, so an active
 * administrator always reaches the server well inside the window.
 */
function keepaliveIntervalMs(idleMs: number): number {
  return Math.min(MAX_KEEPALIVE_MS, idleMs / 2);
}

const ACTIVITY_EVENTS: Array<keyof WindowEventMap> = [
  'mousedown',
  'keydown',
  'scroll',
  'touchstart',
  'click',
];

export function IdleLogout(): null {
  const { status, me, logout } = useAuth();
  const configured = me?.idleLogoutMinutes;
  const timeoutMinutes =
    typeof configured === 'number' && Number.isFinite(configured) && configured > 0
      ? configured
      : DEFAULT_IDLE_MINUTES;

  useEffect(() => {
    if (status !== 'authenticated') return undefined;
    const idleMs = timeoutMinutes * 60_000;
    const keepaliveMs = keepaliveIntervalMs(idleMs);
    let timer: ReturnType<typeof setTimeout>;
    // The session was just read when the shell signed in or mounted.
    let lastKeepalive = Date.now();

    const keepalive = (): void => {
      const now = Date.now();
      if (now - lastKeepalive < keepaliveMs) return;
      lastKeepalive = now;
      apiClient.get('/api/v1/admin/me').catch(() => undefined);
    };
    const onActivity = (): void => {
      arm();
      keepalive();
    };
    const arm = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void logout();
      }, idleMs);
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') arm();
    };

    for (const evt of ACTIVITY_EVENTS) {
      window.addEventListener(evt, onActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', onVisibility);
    arm();

    return () => {
      clearTimeout(timer);
      for (const evt of ACTIVITY_EVENTS) {
        window.removeEventListener(evt, onActivity);
      }
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [status, timeoutMinutes, logout]);

  return null;
}
