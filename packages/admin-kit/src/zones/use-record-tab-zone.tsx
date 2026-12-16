/**
 * The host's end of a **record-tab zone** — the tabs other modules add to a
 * record's tab strip (`specs/183-record-tab-contributions/contracts/record-tab-zone.md`
 * RT3–RT5; FR-004–FR-008).
 *
 * A hook and not a component, because the host needs the contributed tabs in
 * two places of one `RecordTabs`: the items, spliced into its own array where
 * the host decides, and the body of the selected one. The host keeps its own
 * strip, its own tabs and its own `?tab=`; it learns nothing about who
 * contributes.
 *
 * - **`tabs` is synchronous.** It is `selectZoneContributions` — both presence
 *   axes, the permission and `match`, decided before any chunk is touched —
 *   minus the contributions that carry no tab data, whose id the host reserves
 *   or whose id an earlier contribution took. Each drop warns once in
 *   development, naming the module.
 * - **Counts are lazy and keyed on values.** A count module is imported only
 *   for a tab in `tabs`, run once per mount and per change of the zone props'
 *   *values* (an unmemoised props literal does not re-read), aborted when it is
 *   superseded and on unmount. While pending, after a failure, or for an
 *   answer that is not a non-negative integer, the tab has no count. Pass
 *   `ready: false` to skip every keyed read (forwards, availability probes and
 *   counts) until the host's props are filled in (issue #2285); omit it or pass
 *   `true` to keep the default behaviour.
 * - **`renderPanel(id)`** renders the contributed panel inside the zone's
 *   error boundary, contribution context and `Suspense`, with `section`
 *   chrome and a `data-module` naming the contributor — or `null` for an id
 *   that is not in `tabs`.
 * - **The reserved ids are the host's declaration's**
 *   (`RECORD_TAB_HOSTS`, `specs/197-universal-record-tabs/contracts/record-tab-hosts.md`
 *   RT7, RT9); the host's `reservedIds` option only adds to them.
 * - **Layer 2a, one Save**
 *   (`specs/197-universal-record-tabs/contracts/record-tab-participation.md` P2): the panel's
 *   contribution context carries the tab id, so a participant registered inside records the tab
 *   it lives on; when the zone props carry a `saveSession`, each tab's `unsaved` is the kit's
 *   words while a counted participant of that tab is dirty; and the `panelKey` option keys the
 *   panel, so the host's reload key remounts it.
 * - **Layer 2b, scopes** (P3): on a host that declares `scopeLevels` and passes its level as the
 *   `scopeLevel` option, a tab whose `scopes` leave that level out reports
 *   `availableAtScope: false` and `renderPanel` returns `null` for it; the host shows its own
 *   notice in the body.
 * - **RT16, `available`** (`specs/209-quote-led-crm/` R-11): a tab whose contribution declares an
 *   availability probe is drawn only once the probe, imported only after presence, permission,
 *   `whenSetting` and `match` passed, answers `true` for these props. Pending, `false` or a
 *   rejection leave it out of `tabs` (no count is read, `renderPanel` answers `null`), so a
 *   `?tab=` naming it falls back to the host's default tab.
 * - **RT17, `forward`**: a forward contribution adds, after this zone's own tabs, the visible tabs
 *   of the zone it forwards from — each judged by its own gates and `match` against the props the
 *   forward's `resolve` chunk derived (`null` → none), rendered and counted with those props, and
 *   carrying its own module. One level: the source zone's own forwards are ignored. A forwarded
 *   tab never displaces a direct one: reserved and duplicate ids are dropped as for any tab.
 */
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  RECORD_TAB_HOSTS,
  type AdminZoneProps,
  type EditorSaveSessionHandle,
  type RecordTabDeclaration,
  type RecordTabZoneName,
  type ScopeRef,
} from '@endora-commerce/contracts';

import { useTranslationContext } from '../i18n/TranslationProvider.js';
import { useSurfaceVisibility } from '../lib/surface-visibility.js';
import { ZoneContributionContext, type ZoneContributionInfo } from '../save-session/contribution-context.js';
import { useDirtyRecordTabs } from '../save-session/SaveSessionProvider.js';
import { EditorSectionChromeProvider } from '../ui/editor-section.js';
import { lazyComponentFor } from './AdminZone.js';
import {
  isForwardContribution,
  useAdminContributions,
  type OwnedZoneContribution,
  type OwnedForwardContribution,
} from './AdminContributionsProvider.js';
import { selectZoneContributions } from './use-admin-zone.js';
import { ZoneErrorBoundary } from './ZoneErrorBoundary.js';

/** One contributed tab, shaped to spread into the kit's `TabItem` (`value: id`). */
export interface RecordTabZoneItem {
  /** The tab's id — the host's `?tab=` value. */
  readonly id: string;
  /** Resolved in the contributing module's bundle. */
  readonly label: string;
  /** `null` while pending, after a failure, or when the tab declares no count. */
  readonly count: number | null;
  /** The accessible name with the count, when the tab declares one and the count is known. */
  readonly countLabel?: string;
  /** The contributing module — the registry entry's key (D-142). */
  readonly module: string;
  /**
   * The kit's "unsaved changes" words while a counted save-session participant of this tab is
   * dirty, absent otherwise (spec 197 P2, FR-032). Spread it into `TabItem.unsaved`, which draws
   * a dot and adds the words to the tab's accessible name.
   */
  readonly unsaved?: string;
  /**
   * Whether the tab's panel supports the host's current scope level (spec 197 P3, FR-040): `true`
   * without the `scopeLevel` option, for a tab that declares no `scopes`, and for one whose
   * `scopes` include the level. When `false` the tab stays in the strip, `renderPanel` returns
   * `null`, and the host shows its own notice in the tab's body (OQ-4 = A).
   */
  readonly availableAtScope: boolean;
}

export interface RecordTabZoneOptions {
  /**
   * Ids the host reserves **beyond** its declaration's. The zone's
   * `RECORD_TAB_HOSTS` entry already reserves the host's own tabs and retired
   * aliases, and the kit reads it itself; this option only adds to that set
   * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT9). A
   * contribution claiming a reserved id is not drawn (183 FR-008).
   */
  readonly reservedIds?: readonly string[];
  /** What a panel shows while its chunk loads — the host's loading line. Default: nothing. */
  readonly fallback?: ReactNode;
  /**
   * Keys the selected panel: a new value remounts it, so it re-reads (spec 197 P2, FR-034). A
   * host with a save session passes the key it bumps on discard-and-reload.
   */
  readonly panelKey?: string | number;
  /**
   * The host's current editor scope level (spec 197 P3, FR-040), passed by a host whose
   * `RECORD_TAB_HOSTS` entry declares `scopeLevels`. Each tab's `availableAtScope` compares its
   * `scopes` with it. Omitted, every tab is available.
   */
  readonly scopeLevel?: ScopeRef['level'];
  /**
   * When `false`, no keyed reads run — forwards, availability probes and counts stay idle —
   * until the host flips it to `true` (or omits it). Use this when zone props fill in after the
   * first render — e.g. a product type that is `''` until the record loads — so a loader without
   * `match` does not run twice on first load (#2285). Tabs without an `available` probe still
   * appear in the strip with no count; tabs that declare one stay out until the probe can run.
   * Default: ready.
   */
  readonly ready?: boolean;
}

export interface RecordTabZone {
  readonly tabs: readonly RecordTabZoneItem[];
  /** The panel of contributed tab `id`, or `null` for an id that is not in `tabs`. */
  renderPanel(id: string): ReactNode;
}

type Counter = (props: unknown, signal: AbortSignal) => Promise<number>;
type Availability = (props: unknown, signal: AbortSignal) => Promise<boolean>;
type ForwardResolver = (props: unknown, signal: AbortSignal) => Promise<Readonly<Record<string, unknown>> | null>;

/** A component contribution and the props it is judged, drawn and counted with. */
interface Candidate {
  readonly contribution: OwnedZoneContribution;
  readonly props: Readonly<Record<string, unknown>>;
  readonly propsKey: string;
}

interface VisibleTab extends Candidate {
  readonly tab: RecordTabDeclaration;
}

const warned = new Set<string>();

function warnOnce(subject: string, message: string, options: { always?: boolean; cause?: unknown } = {}): void {
  if (!options.always && !import.meta.env.DEV) return;
  if (warned.has(subject)) return;
  warned.add(subject);
  if (options.cause === undefined) console.warn(message);
  else console.warn(message, options.cause);
}

/** The zone props' save-session handle, when the host's zone carries one (spec 197 P1). */
function sessionHandleOf(props: Readonly<Record<string, unknown>>): EditorSaveSessionHandle | null {
  const handle = props['saveSession'];
  if (handle === null || typeof handle !== 'object') return null;
  return typeof (handle as { sessionId?: unknown }).sessionId === 'string' ? (handle as EditorSaveSessionHandle) : null;
}

/**
 * Whether a tab's panel supports `level` (197 P3, FR-040): every tab without a level, a tab that
 * declares no `scopes` at every level, and otherwise the levels its `scopes` list.
 */
function availableAt(tab: RecordTabDeclaration, level: ScopeRef['level'] | undefined): boolean {
  return level === undefined || tab.scopes === undefined || tab.scopes.includes(level);
}

/** The zone props as a value, so two literals with the same values are the same read. */
function propsKeyOf(props: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(
    Object.keys(props)
      .sort()
      .map((key) => [key, props[key]]),
  );
}

/** The key of one forward: its module and the zone it forwards from. */
function forwardIdOf(forward: OwnedForwardContribution): string {
  return `${forward.module}:${forward.forward.from}`;
}

/** The key of one availability answer: the tab, and the props value it was asked for. */
function availabilityIdOf(candidate: VisibleTab): string {
  return `${candidate.contribution.module}:${candidate.tab.id}@${candidate.propsKey}`;
}

/** The contributions that become tabs, in order, minus the ones that may not (FR-008). */
function visibleTabs(
  candidates: readonly Candidate[],
  zone: string,
  reserved: ReadonlySet<string>,
): VisibleTab[] {
  const taken = new Map<string, string>();
  const tabs: VisibleTab[] = [];
  for (const candidate of candidates) {
    const { tab, module } = candidate.contribution;
    if (tab === undefined) {
      warnOnce(
        `untabbed:${zone}:${module}`,
        `[admin-zone] '${module}' contributes to the record-tab zone '${zone}' without tab data; ` +
          'it is not drawn. Declare it with recordTabComponent().',
      );
      continue;
    }
    if (reserved.has(tab.id)) {
      warnOnce(
        `reserved:${zone}:${module}:${tab.id}`,
        `[admin-zone] '${module}' contributes the tab '${tab.id}' to '${zone}', ` +
          'which is one of the host’s own tabs; the host’s tab wins and the contribution is not drawn.',
      );
      continue;
    }
    const earlier = taken.get(tab.id);
    if (earlier !== undefined) {
      warnOnce(
        `duplicate:${zone}:${module}:${tab.id}`,
        `[admin-zone] '${module}' contributes the tab '${tab.id}' to '${zone}', ` +
          `which '${earlier}' already contributes; the earlier one wins and this one is not drawn.`,
      );
      continue;
    }
    taken.set(tab.id, module);
    tabs.push({ ...candidate, tab });
  }
  return tabs;
}

/** One asynchronous read, keyed on its subject and props value. */
interface KeyedRead<T> {
  readonly id: string;
  readonly run: (signal: AbortSignal) => Promise<T>;
  readonly onFailure: (failure: unknown) => void;
}

/**
 * Run each read once per id while it is wanted, and answer by id. A read whose id leaves the set
 * is aborted and its answer dropped; a read whose id stays is never restarted, so an answer
 * landing for one id does not blank or re-run another. Everything in flight is aborted on unmount.
 */
function useKeyedReads<T>(reads: readonly KeyedRead<T>[]): ReadonlyMap<string, T> {
  const [answers, setAnswers] = useState<ReadonlyMap<string, T>>(() => new Map());
  // One controller per wanted id, kept after the read settles so leaving the set or unmounting
  // still aborts its signal (RT3).
  const controllers = useRef(new Map<string, AbortController>());
  const latest = useRef(reads);
  latest.current = reads;
  const idsKey = reads.map((read) => read.id).join('\n');

  useEffect(() => {
    const wanted = new Set(latest.current.map((read) => read.id));
    for (const [id, controller] of controllers.current) {
      if (wanted.has(id)) continue;
      controller.abort();
      controllers.current.delete(id);
    }
    setAnswers((previous) => {
      if ([...previous.keys()].every((id) => wanted.has(id))) return previous;
      return new Map([...previous].filter(([id]) => wanted.has(id)));
    });
    for (const read of latest.current) {
      if (controllers.current.has(read.id)) continue;
      const controller = new AbortController();
      controllers.current.set(read.id, controller);
      read.run(controller.signal).then(
        (value) => {
          if (controller.signal.aborted) return;
          setAnswers((previous) => new Map(previous).set(read.id, value));
        },
        (failure: unknown) => {
          if (controller.signal.aborted) return;
          read.onFailure(failure);
        },
      );
    }
  }, [idsKey]);

  useEffect(() => {
    const running = controllers.current;
    return (): void => {
      for (const controller of running.values()) controller.abort();
      running.clear();
    };
  }, []);

  return answers;
}

/**
 * The tabs contributed to the record-tab zone `zone` at this mount, and their
 * panels.
 *
 * ```tsx
 * const contributed = useRecordTabZone('opportunity.detail.tabs', { opportunityId });
 * ```
 *
 * The ids no contribution may take are the zone's `RECORD_TAB_HOSTS`
 * declaration's `reservedIds`, united with `options.reservedIds` when the host
 * passes extra ones (RT9).
 *
 * The zone name is a **string literal** at every call site (Z7):
 * `check:admin-zones` reads it as the zone's render site.
 */
export function useRecordTabZone<Z extends RecordTabZoneName>(
  zone: Z,
  props: AdminZoneProps<Z>,
  options: RecordTabZoneOptions = {},
): RecordTabZone {
  const contributions = useAdminContributions();
  const isVisible = useSurfaceVisibility();
  const { t } = useTranslationContext();
  const propsRecord = props as unknown as Readonly<Record<string, unknown>>;
  const propsKey = propsKeyOf(propsRecord);
  const declared: readonly string[] = RECORD_TAB_HOSTS[zone].reservedIds;
  const reservedKey = JSON.stringify([...declared, ...(options.reservedIds ?? [])]);

  // This zone's own contributions, every gate decided (RT3) — and its forwards among them, whose
  // own gates are decided by the same selection before anything is resolved (RT17).
  const selected = useMemo(
    () => selectZoneContributions(contributions, zone, propsRecord, isVisible),
    // Keyed on the props' values, not their identity (RT3): a literal written
    // at the call site is a new object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contributions, zone, propsKey, isVisible],
  );
  const forwards = useMemo(() => selected.filter(isForwardContribution), [selected]);

  // Every asynchronous answer — a forward's props, a tab's availability, a tab's count — is keyed
  // on its own subject and props value, so an answer landing for one tab never restarts or blanks
  // another's (RT3, RT16: once per props value). `ready: false` passes no reads until the host's
  // props are filled in (#2285).
  const ready = options.ready !== false;
  const resolved = useKeyedReads<Readonly<Record<string, unknown>> | null>(
    ready
      ? forwards.map((forward) => ({
          id: `${forwardIdOf(forward)}@${propsKey}`,
          run: async (signal) => {
            const loaded = await forward.resolve();
            const value = await (loaded.default as ForwardResolver)(propsRecord, signal);
            return value !== null && typeof value === 'object' ? value : null;
          },
          onFailure: (failure) =>
            // Nothing is forwarded; the page reports nothing.
            warnOnce(
              `forward:${zone}:${forwardIdOf(forward)}`,
              `[admin-zone] '${forward.module}' could not resolve the props of '${forward.forward.from}' for '${zone}'; ` +
                'its tabs are not drawn.',
              { always: true, cause: failure },
            ),
        }))
      : [],
  );

  const candidates = useMemo(() => {
    const list: Candidate[] = selected
      .filter((contribution) => !isForwardContribution(contribution))
      .map((contribution) => ({ contribution, props: propsRecord, propsKey }));
    for (const forward of forwards) {
      const fromProps = resolved.get(`${forwardIdOf(forward)}@${propsKey}`);
      if (fromProps === undefined || fromProps === null) continue;
      const fromKey = propsKeyOf(fromProps);
      for (const contribution of selectZoneContributions(contributions, forward.forward.from, fromProps, isVisible)) {
        // One level: a forward of the zone forwarded from is ignored.
        if (isForwardContribution(contribution)) continue;
        list.push({ contribution, props: fromProps, propsKey: fromKey });
      }
    }
    return visibleTabs(list, zone, new Set(JSON.parse(reservedKey) as string[]));
    // `selected` and `forwards` carry the props; `propsKey` is their value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, forwards, resolved, propsKey, contributions, isVisible, reservedKey, zone]);

  /** RT16 — the availability probes, imported only for a tab that passed every gate. */
  const availability = useKeyedReads<boolean>(
    ready
      ? candidates.flatMap((candidate) => {
          const load = candidate.contribution.available;
          if (load === undefined) return [];
          return [
            {
              id: availabilityIdOf(candidate),
              run: async (signal: AbortSignal) => {
                const loaded = await load();
                return (await (loaded.default as Availability)(candidate.props, signal)) === true;
              },
              onFailure: (failure: unknown) =>
                // Not drawn, nothing shown to the reader; a development warning names the module.
                warnOnce(
                  `available:${zone}:${candidate.contribution.module}:${candidate.tab.id}`,
                  `[admin-zone] '${candidate.contribution.module}' could not tell whether its tab '${candidate.tab.id}' ` +
                    `is available in '${zone}'; it is not drawn.`,
                  { cause: failure },
                ),
            },
          ];
        })
      : [],
  );

  const visible = useMemo(
    () =>
      candidates.filter(
        (candidate) =>
          candidate.contribution.available === undefined || availability.get(availabilityIdOf(candidate)) === true,
      ),
    [candidates, availability],
  );

  /** The counts, one read per drawn tab and props value; none before a tab is drawn. */
  const counts = useKeyedReads<number | null>(
    ready
      ? visible.flatMap((candidate) => {
          const load = candidate.contribution.count;
          if (load === undefined) return [];
          return [
            {
              id: availabilityIdOf(candidate),
              run: async (signal: AbortSignal) => {
                const loaded = await load();
                const value = await (loaded.default as Counter)(candidate.props, signal);
                return Number.isInteger(value) && value >= 0 ? value : null;
              },
              onFailure: (failure: unknown) =>
                // The tab stays without a count; the page reports nothing (User Story 1, scenario 4).
                warnOnce(
                  `count:${zone}:${candidate.contribution.module}`,
                  `[admin-zone] '${candidate.contribution.module}' could not count its tab in '${zone}'; it is shown without a count.`,
                  { always: true, cause: failure },
                ),
            },
          ];
        })
      : [],
  );

  // Layer 2a: the tabs whose participants hold a counted change. No session, no tab.
  const dirtyTabs = useDirtyRecordTabs(sessionHandleOf(propsRecord));

  // Layer 2b: the host's level, when it declares scope levels and passes it.
  const { scopeLevel } = options;

  const tabs = useMemo(
    () =>
      visible.map(({ contribution, tab, propsKey: tabPropsKey }): RecordTabZoneItem => {
        const { module } = contribution;
        const label = t(module, tab.labelKey);
        const count = counts.get(availabilityIdOf({ contribution, tab, props: propsRecord, propsKey: tabPropsKey })) ?? null;
        return {
          id: tab.id,
          label,
          count,
          module,
          ...(tab.countLabelKey !== undefined && count !== null
            ? { countLabel: t(module, tab.countLabelKey, { label, count }) }
            : {}),
          ...(dirtyTabs.has(tab.id) ? { unsaved: t('core', 'recordTabs.unsaved') } : {}),
          availableAtScope: availableAt(tab, scopeLevel),
        };
      }),
    // `propsRecord` only completes the key's shape; the key reads `propsKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, counts, t, dirtyTabs, scopeLevel],
  );

  const fallback = options.fallback ?? null;
  const { panelKey } = options;
  const renderPanel = (id: string): ReactNode => {
    const entry = visible.find((candidate) => candidate.tab.id === id);
    // Outside its scopes the panel is not mounted, so its chunk is not fetched (197 P3, OQ-4 = A).
    if (entry === undefined || !availableAt(entry.tab, scopeLevel)) return null;
    const { contribution } = entry;
    const Component = lazyComponentFor(contribution.component);
    const info: ZoneContributionInfo = {
      module: contribution.module,
      zone,
      weight: contribution.weight,
      ...(contribution.requiredPermission === undefined
        ? {}
        : { requiredPermission: contribution.requiredPermission }),
      // A participant registered inside records the tab it lives on (197 P2, R5).
      tabId: id,
    };
    // The host's reload key remounts the panel, so it re-reads (197 P2, R10).
    const boundaryKey =
      panelKey === undefined ? `${contribution.module}:${id}` : `${contribution.module}:${id}:${String(panelKey)}`;
    // `data-module` names the panel's origin, as `TabItem.module` names the
    // button's (197 FR-006b); the wrapper is a plain block and adds no chrome.
    // A forwarded panel gets the props its forward resolved (RT17).
    return (
      <div data-module={contribution.module}>
        <EditorSectionChromeProvider chrome="section">
          <ZoneErrorBoundary key={boundaryKey} module={contribution.module} zone={zone}>
            <ZoneContributionContext.Provider value={info}>
              <Suspense fallback={fallback}>
                <Component {...(entry.props as Record<string, unknown>)} />
              </Suspense>
            </ZoneContributionContext.Provider>
          </ZoneErrorBoundary>
        </EditorSectionChromeProvider>
      </div>
    );
  };

  return { tabs, renderPanel };
}
