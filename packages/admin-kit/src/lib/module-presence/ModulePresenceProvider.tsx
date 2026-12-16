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
import type { AdminModulePresenceResponse, ModulePresence, SurfaceFlags } from '@endora-commerce/contracts';
import { getModulePresence } from './api.js';

/**
 * The effective enabled-set, fetched once and read by every admin surface —
 * feature 073, FR-031.
 *
 * Constitution XVII: a module that is off contributes no sidebar entry, palette
 * action, widget, tab or settings group. Both frontends resolve that from the
 * server's projection; nothing here recombines the two axes, because `present`
 * arrives precomputed. That is what makes "off means absent" one decision
 * rather than several implementations that can disagree.
 *
 * Mirrors `AdminActionsProvider`: fetched on mount, refreshable on demand, no
 * lifecycle pub/sub bridge on the admin side (there is none today). The one
 * caller that changes presence — the activation control — calls `refresh()`
 * itself, so an operator sees their own flip take effect immediately.
 *
 * **Fail-closed while unresolved.** Until the first response lands, `isPresent`
 * answers `false` for a module it has not heard of, so a surface belonging to a
 * switched-off module never flashes on screen before disappearing. The one
 * exception is a failed fetch: an admin whose presence request errored would
 * otherwise be left with an empty sidebar and no way to diagnose it, so a
 * failure degrades to "show everything" and the gated routes 503 honestly.
 */

export interface ModulePresenceContextValue {
  modules: ModulePresence[];
  /** `true` when the module is effectively present, i.e. safe to advertise. */
  isPresent: (moduleId: string) => boolean;
  /** The full record, for a surface that must render the two axes differently. */
  presenceOf: (moduleId: string) => ModulePresence | undefined;
  /**
   * The serving process is TTL-refreshing because its pub/sub link is
   * unhealthy, so this projection may lag a flip made elsewhere. Only the
   * platform screen renders it — every other surface would only be able to
   * report the staleness, not do anything about it.
   */
  degraded: boolean;
  /**
   * `specs/209-quote-led-crm/` R-11 — the session's surface flags, setting code → global value,
   * as the presence payload carried them. Read through {@link surfaceFlag}.
   */
  surfaceFlags: Readonly<SurfaceFlags>;
  /**
   * The flag `code`, or `undefined` when the payload does not carry it. **Never degrades open**:
   * a failed presence fetch shows every module-gated surface, but a flag it never delivered
   * stays unknown, so a surface conditioned on it stays hidden.
   */
  surfaceFlag: (code: string) => boolean | undefined;
  isLoading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
}

const ModulePresenceContext = createContext<ModulePresenceContextValue | null>(null);

export interface ModulePresenceProviderProps {
  /** Optional pre-supplied projection; tests use this to skip the boot fetch. */
  initial?: AdminModulePresenceResponse;
  children: ReactNode;
}

export function ModulePresenceProvider(props: ModulePresenceProviderProps): ReactNode {
  const { initial, children } = props;
  const [modules, setModules] = useState<ModulePresence[]>(initial?.modules ?? []);
  const [degraded, setDegraded] = useState(initial?.degraded ?? false);
  const [surfaceFlags, setSurfaceFlags] = useState<Readonly<SurfaceFlags>>(initial?.surfaceFlags ?? {});
  const [isLoading, setIsLoading] = useState(initial == null);
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);
  // Sync guard so a double-click before React re-disables the button still
  // collapses to one in-flight refresh.
  const refreshInFlight = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setIsLoading(true);
    setTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (initial != null && tick === 0) return;
    let cancelled = false;
    setIsLoading(true);
    void (async () => {
      try {
        const res = await getModulePresence();
        if (cancelled) return;
        setModules(res.modules);
        setDegraded(res.degraded);
        // An older server sends no flags: none is known, so each reads as its declared default, false.
        setSurfaceFlags(res.surfaceFlags ?? {});
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err : new Error(String(err)));
        if (import.meta.env.DEV) {
          console.warn('[module-presence] fetch failed', err);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
          refreshInFlight.current = false;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // `initial` is a boot-time prop; re-running on its identity would refetch
    // on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  const value = useMemo<ModulePresenceContextValue>(() => {
    const byId = new Map(modules.map((m) => [m.id, m]));
    // A failed fetch leaves an operator with no projection at all. Hiding
    // everything would be indistinguishable from a broken deployment, so this
    // one case degrades open and lets the gated routes answer for themselves.
    const unresolved = error !== null && modules.length === 0;
    return {
      modules,
      isPresent: (moduleId: string): boolean => byId.get(moduleId)?.present ?? unresolved,
      presenceOf: (moduleId: string): ModulePresence | undefined => byId.get(moduleId),
      degraded,
      surfaceFlags,
      // Own-property read: a flag named like an `Object.prototype` member is still unknown.
      surfaceFlag: (code: string): boolean | undefined =>
        Object.prototype.hasOwnProperty.call(surfaceFlags, code) ? surfaceFlags[code] : undefined,
      isLoading,
      error,
      refresh,
    };
  }, [modules, degraded, surfaceFlags, isLoading, error, refresh]);

  return (
    <ModulePresenceContext.Provider value={value}>
      {children}
    </ModulePresenceContext.Provider>
  );
}

/**
 * The provider's value, or `null` when none is mounted — for a kit primitive
 * that must render without one and fail closed (no module present). Internal
 * to the kit; a screen calls {@link useModulePresence}, which refuses.
 */
export function useOptionalModulePresence(): ModulePresenceContextValue | null {
  return useContext(ModulePresenceContext);
}

/**
 * Re-read the presence payload — and with it the surface flags — after a write that may change
 * them (`specs/209-quote-led-crm/` R-11: a settings write). A no-op where no provider is mounted,
 * so a screen rendered on its own (a test, a storybook) does not have to mount one to save.
 */
export function useModulePresenceRefresh(): () => Promise<void> {
  const ctx = useContext(ModulePresenceContext);
  return ctx?.refresh ?? noRefresh;
}

const noRefresh = async (): Promise<void> => {};

/**
 * A key that changes exactly when the surface flags change (`specs/209-quote-led-crm/` T057) —
 * for a provider that holds a server-filtered list conditioned on them (the command palette's
 * actions) and must re-read it. `''` where no provider is mounted.
 */
export function useSurfaceFlagsKey(): string {
  const flags = useContext(ModulePresenceContext)?.surfaceFlags;
  if (flags === undefined) return '';
  return Object.keys(flags)
    .sort()
    .map((code) => `${code}=${String(flags[code])}`)
    .join('&');
}

export function useModulePresence(): ModulePresenceContextValue {
  const ctx = useContext(ModulePresenceContext);
  if (!ctx) {
    throw new Error(
      '[module-presence] useModulePresence called outside <ModulePresenceProvider>; wrap your app tree first.',
    );
  }
  return ctx;
}
