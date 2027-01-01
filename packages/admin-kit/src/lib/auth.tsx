import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ADMIN_PREFERENCES_DEFAULTS,
  federatedSignInErrorCodeSchema,
  type AdminPreferences,
  type FederatedSignInErrorCode,
} from '@endora-commerce/contracts';
import { ApiError, apiClient, onUnauthorized } from './api-client.js';
import { AdminPreferencesProvider } from './admin-preferences/AdminPreferencesProvider.js';

/**
 * Admin auth context. The session lives in the `b2b_admin_session` httpOnly
 * cookie issued by `POST /api/v1/auth/admin/login` — a cookie distinct from the
 * storefront's `b2b_session` so an admin and a customer can be signed in at the
 * same time in one browser; this client polls
 * `GET /api/v1/admin/me` on mount to learn whether a session exists and to
 * fetch the current admin's role + permissions for permission-aware UI gates.
 *
 * ## Published by the kit since feature 091's P3
 *
 * `useAuth` is what a screen calls to gate a control the signed-in operator may
 * not use, so a module package that could not name it rendered every control
 * live to a read-only operator, who filled the form in and got a 403 on save.
 * It stayed in `admin/src` through Phase 1b for a reason that was a measurement
 * rather than a design question — 23 admin test files replaced this module at
 * its `@/lib/auth` path, and `vi.mock` keys on a module id, so moving it here
 * put the `useSurfaceVisibility` → `useAuth` seam inside the package where
 * those mocks cannot reach it. P3 is the merge request that pays that.
 *
 * ## `apiClient` comes from `./api-client.js`, not from the `./lib` barrel
 *
 * The three components P2 published take it from `../../lib/index.js`, because
 * a test outside the package substitutes their collaborator and `vi.mock` can
 * only name a subpath the `exports` map declares. That reasoning does not reach
 * this file, twice over. The collaborator a session test needs to substitute is
 * the **payload**, not the transport, and `initial` below is the prop for it —
 * the shape `ModulePresenceProvider` has published since feature 073. And this
 * file is itself a member of that barrel, so naming it would be a cycle — and P3
 * measured how that cycle resolves: a member importing `./index.js` under a
 * `vi.mock` factory that calls `importActual` gets the **real** module back, so
 * the stub is bypassed silently and the request goes out to whatever is
 * listening on the API origin. A seam that fails that way is worse than none.
 */

export interface AdminMe {
  adminUser: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    adminRoleId: string | null;
    twoFactorEnabled: boolean;
    status: 'active' | 'inactive';
    /**
     * Feature 019 — Admin UI preferred language; null = no preference saved
     * (default to English). Any enabled translation language since spec 206.
     */
    preferredLanguage: string | null;
    /** Feature 171 (US6) — the author avatar, a library asset id. */
    avatarAssetId?: string | null;
    /** Feature 171 (US6) — the author biography per language. */
    bio?: Record<string, string> | null;
  };
  role: {
    id: string;
    code: string;
    name: string;
    permissions: string[];
  } | null;
  permissions: string[];
  /**
   * The operator's `admin.idle_logout_minutes`, delivered with the session so
   * an administrator without `settings:read` is held to it too. `null` when the
   * backend could not resolve a usable value; absent from a backend that
   * predates the field. Either way the consumer applies its own default.
   */
  idleLogoutMinutes?: number | null;
  /**
   * Feature 164 — the admin's own Admin UI preferences (FR-016). `null` when the
   * server could not read them; absent from a backend that predates the field.
   * A **fetched** session in either state opens with the defaults and saves
   * nothing until a later load succeeds (FR-018). A session **seeded** through
   * `initial` without the field is read as the defaults, available — the test
   * that seeded it chose it.
   */
  preferences?: AdminPreferences | null;
  /**
   * `specs/202-product-visibility-rules/` FR-102 — present, and only ever `true`, when the
   * administrator's role is mapped to a visibility category or fail-closed while
   * `product_visibility_rules` is present. Absent otherwise, and from a backend that predates it.
   * Read it through `useAuth().productVisibilityRestricted`.
   */
  productVisibilityRestricted?: true;
}

interface AuthState {
  status: 'loading' | 'authenticated' | 'unauthenticated';
  me: AdminMe | null;
  /**
   * Last error from a login attempt, surfaced by LoginPage: the backend's own
   * sentence. `null` when the attempt failed without one — see
   * `lastLoginReason`.
   */
  lastLoginError: string | null;
  /**
   * Why the sign-in screen shows a notice, where it words it itself:
   * `'session_expired'` for the notice set when a signed-in session answers
   * 401; `'sign_in_failed'` / `'verification_failed'` for a password or code
   * step that failed with no backend sentence to show (the network dropped, the
   * answer was no error envelope), with `lastLoginError` left `null`. The kit
   * holds no copy for these: the sign-in screen renders before any translation
   * bundle can be fetched, so its words are the shell's pre-auth copy (issue
   * #1481). `null` for every other message, so the title never has to be
   * guessed from the text.
   */
  lastLoginReason: LoginErrorReason | null;
  /**
   * Issue #813 — the code a refused federated sign-in came back with
   * (`/login?error=<code>`), for LoginPage to word from its own copy. Never the
   * raw `?error=` value: a value that is not a `federatedSignInErrorCodeSchema`
   * code arrives as `sign_in_failed`. Cleared by the next sign-in attempt.
   */
  federatedSignInError: FederatedSignInErrorCode | null;
  /** Feature 042 — set when login returned `mfaRequired`; LoginPage then
   *  renders the second-step code screen. */
  mfaChallengeId: string | null;
}

interface AuthContextValue extends AuthState {
  login(email: string, password: string): Promise<void>;
  /** Feature 042 — complete the second step with a TOTP/recovery code. */
  verifyMfa(code: string): Promise<void>;
  /** Feature 042 — abandon the second step and return to the password form. */
  cancelMfa(): void;
  logout(): Promise<void>;
  hasPermission(code: string): boolean;
  /**
   * Issue #458 — whether any one of `codes` is held; `false` for an empty list.
   *
   * The any-of a screen gates a control on. Write the codes as a literal array
   * at the call: the permission inventory reads that literal, so every member is
   * checked for grantability and judged against the others by the foreign-gate
   * sweep — `codes.some((code) => hasPermission(code))` hides all of them.
   */
  hasAnyPermission(codes: readonly string[]): boolean;
  /**
   * `specs/202-product-visibility-rules/` FR-102 — whether the server refuses this administrator
   * the actions a restricted product visibility rules out (creating an API key, starting an
   * impersonation). `false` while signed out, for an unrestricted role, and whenever
   * `product_visibility_rules` is absent or off — so a screen gates on this alone, never on the
   * module's presence. A courtesy: the server still refuses (FR-098, FR-099), and a mapping made
   * after sign-in shows from the next `refresh()`.
   */
  productVisibilityRestricted: boolean;
  refresh(): Promise<void>;
}

/** See {@link AuthState.lastLoginReason}. */
export type LoginErrorReason = 'session_expired' | 'sign_in_failed' | 'verification_failed';

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * What a federated sign-in left in the address when it came back to the Admin
 * UI: a pending second-step challenge (`#mfa-challenge=<id>`), or the code a
 * refused attempt was answered with (`/login?error=<code>`). Both are taken
 * out of the address bar as soon as they are read — the challenge travels in
 * the fragment precisely because a fragment never reaches a server, and it
 * should not outlive the moment it is moved into memory either.
 *
 * Issue #813 — `?error=` is text anyone can put there with a crafted link, so
 * only a `federatedSignInErrorCodeSchema` code is passed on. Any other value, a
 * sentence an older backend sent included, is passed on as `sign_in_failed`:
 * the screen still says the sign-in failed, and never prints what it was given.
 */
function takeFederatedHandover(): {
  challengeId: string | null;
  error: FederatedSignInErrorCode | null;
} {
  if (typeof window === 'undefined') return { challengeId: null, error: null };
  const { hash, pathname, search } = window.location;
  const fragment = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const challengeId = fragment.get('mfa-challenge') || null;
  const query = new URLSearchParams(search);
  const raw = pathname.endsWith('/login') ? query.get('error') || null : null;
  if (challengeId === null && raw === null) return { challengeId: null, error: null };
  const error =
    raw === null ? null : (federatedSignInErrorCodeSchema.safeParse(raw).data ?? 'sign_in_failed');
  if (raw !== null) query.delete('error');
  const rest = query.toString();
  window.history.replaceState(
    window.history.state,
    '',
    `${pathname}${rest ? `?${rest}` : ''}${challengeId !== null ? '' : hash}`,
  );
  return { challengeId, error };
}

export interface AuthProviderProps {
  /**
   * A session already in hand, which makes the provider start `authenticated`
   * and skip the boot fetch.
   *
   * The same prop `ModulePresenceProvider` has carried since feature 073, and
   * for the same two callers: a host that has the projection already, and a
   * test that wants the **real** provider — the real `hasPermission`, the real
   * context, the real `useSurfaceVisibility` reading it — over a session it
   * chose. Replacing the module instead is what P3 exists to stop; a permission
   * gate asserted against a stub of the predicate asserts nothing.
   */
  readonly initial?: AdminMe;
  readonly children: ReactNode;
}

export function AuthProvider({ initial, children }: AuthProviderProps): ReactNode {
  // Read once, on the first render: a federated sign-in hands over here.
  const [handover] = useState(() =>
    initial === undefined ? takeFederatedHandover() : { challengeId: null, error: null },
  );
  const [state, setState] = useState<AuthState>(
    initial === undefined
      ? {
          status: 'loading',
          me: null,
          lastLoginError: null,
          lastLoginReason: null,
          federatedSignInError: handover.error,
          mfaChallengeId: handover.challengeId,
        }
      : {
          status: 'authenticated',
          me: initial,
          lastLoginError: null,
          lastLoginReason: null,
          federatedSignInError: null,
          mfaChallengeId: null,
        },
  );
  // Feature 042 — holds the pending challenge id across renders so `verifyMfa`
  // never reads a stale closure.
  const challengeRef = useRef<string | null>(handover.challengeId);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const res = await apiClient.get<{ data: AdminMe }>('/api/v1/admin/me');
      setState({
        status: 'authenticated',
        me: res.data,
        lastLoginError: null,
        lastLoginReason: null,
        federatedSignInError: null,
        mfaChallengeId: null,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        // Signed out — but a second step already under way (a federated
        // sign-in's handover) and the refusal it came back with stay.
        setState((prev) => ({
          status: 'unauthenticated',
          me: null,
          lastLoginError: prev.lastLoginError,
          lastLoginReason: prev.lastLoginReason,
          federatedSignInError: prev.federatedSignInError,
          mfaChallengeId: challengeRef.current,
        }));
        return;
      }
      // Other errors — treat as unauthenticated so the user sees the login
      // page and can retry; the stack trace is left in the console for ops.
      // (The `eslint-disable-next-line no-console` this line carried in
      // `admin/src` is redundant here: the kit's config allows `console.error`.)
      console.error('Failed to load /admin/me', err);
      setState({
        status: 'unauthenticated',
        me: null,
        lastLoginError: null,
        lastLoginReason: null,
        federatedSignInError: null,
        mfaChallengeId: null,
      });
    }
  }, []);

  useEffect(() => {
    // A seeded provider has its session already; refetching would overwrite it
    // with whatever the transport answers, which for a test is nothing at all.
    // `refresh()` stays available, so a caller that seeds can still re-read.
    if (initial !== undefined) return;
    void refresh();
    // `initial` is a boot-time prop; re-running on its identity would refetch
    // on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  useEffect(
    () =>
      onUnauthorized(() => {
        setState((prev) =>
          prev.status === 'authenticated'
            ? {
                status: 'unauthenticated',
                me: null,
                lastLoginError: 'Your session expired. Please sign in again.',
                lastLoginReason: 'session_expired',
                federatedSignInError: null,
                mfaChallengeId: null,
              }
            : prev,
        );
      }),
    [],
  );

  const login = useCallback(
    async (email: string, password: string): Promise<void> => {
      try {
        const res = await apiClient.post<{
          data: { status: 'authenticated' | 'mfaRequired' | 'mfaSetupRequired'; challengeId?: string };
        }>('/api/v1/auth/admin/login', { email, password });
        const data = res.data;
        if (data.status === 'mfaRequired') {
          challengeRef.current = data.challengeId ?? null;
          setState((prev) => ({
            ...prev,
            lastLoginError: null,
            lastLoginReason: null,
            federatedSignInError: null,
            mfaChallengeId: data.challengeId ?? null,
          }));
          return;
        }
        if (data.status === 'mfaSetupRequired') {
          setState((prev) => ({
            ...prev,
            lastLoginError:
              'Two-step verification is required for your account. Please contact a platform administrator to finish setup.',
            lastLoginReason: null,
            federatedSignInError: null,
          }));
          return;
        }
        await refresh();
      } catch (err) {
        const worded = err instanceof ApiError;
        setState((prev) => ({
          ...prev,
          lastLoginError: worded ? err.envelope.error.message : null,
          lastLoginReason: worded ? null : 'sign_in_failed',
          federatedSignInError: null,
        }));
      }
    },
    [refresh],
  );

  const verifyMfa = useCallback(
    async (code: string): Promise<void> => {
      const challengeId = challengeRef.current;
      if (!challengeId) return;
      try {
        await apiClient.post<{ data: { status: 'authenticated' } }>(
          '/api/v1/auth/admin/mfa/verify',
          { challengeId, code },
        );
        challengeRef.current = null;
        setState((prev) => ({
          ...prev,
          mfaChallengeId: null,
          lastLoginError: null,
          lastLoginReason: null,
          federatedSignInError: null,
        }));
        await refresh();
      } catch (err) {
        const worded = err instanceof ApiError;
        setState((prev) => ({
          ...prev,
          lastLoginError: worded ? err.envelope.error.message : null,
          lastLoginReason: worded ? null : 'verification_failed',
          federatedSignInError: null,
        }));
      }
    },
    [refresh],
  );

  const cancelMfa = useCallback((): void => {
    challengeRef.current = null;
    setState((prev) => ({
      ...prev,
      mfaChallengeId: null,
      lastLoginError: null,
      lastLoginReason: null,
      federatedSignInError: null,
    }));
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await apiClient.post<void>('/api/v1/auth/admin/logout');
    } catch {
      // Ignore logout errors — we still drop local state so the user
      // returns to the login page.
    }
    setState({
      status: 'unauthenticated',
      me: null,
      lastLoginError: null,
      lastLoginReason: null,
      federatedSignInError: null,
      mfaChallengeId: null,
    });
  }, []);

  // Feature 164 — the store the preference hooks read. Seeded sessions without
  // the field read as the defaults; fetched ones as unavailable (see `AdminMe`).
  const [seeded] = useState(() => initial !== undefined);
  const signedIn = state.status === 'authenticated' ? state.me : null;
  const preferences =
    signedIn === null
      ? null
      : signedIn.preferences === undefined
        ? seeded
          ? ADMIN_PREFERENCES_DEFAULTS
          : null
        : signedIn.preferences;

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      login,
      verifyMfa,
      cancelMfa,
      logout,
      refresh,
      hasPermission: (code: string): boolean => {
        const perms = state.me?.permissions ?? [];
        return perms.includes('*') || perms.includes(code);
      },
      hasAnyPermission: (codes: readonly string[]): boolean => {
        const perms = state.me?.permissions ?? [];
        if (codes.length === 0) return false;
        return perms.includes('*') || codes.some((code) => perms.includes(code));
      },
      productVisibilityRestricted: state.me?.productVisibilityRestricted === true,
    }),
    [state, login, verifyMfa, cancelMfa, logout, refresh],
  );

  return (
    <AuthContext.Provider value={value}>
      <AdminPreferencesProvider adminUserId={signedIn?.adminUser.id ?? null} initial={preferences}>
        {children}
      </AdminPreferencesProvider>
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
