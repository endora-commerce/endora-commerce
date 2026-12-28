/**
 * The common case: render every contribution to this mount, in order (feature
 * 091, P4a; Z6/Z8).
 *
 * `useAdminZone` is the primitive and stays exported, because a host whose zone
 * is not a stack of components needs the list rather than the rendering — a tab
 * strip counts its contributions, and `<RouteTabsZone>` is built on the hook,
 * not on this.
 *
 * Generic on the literal zone name, so `props` is checked against
 * `AdminZonePropsMap` at the host's end (Z3). That is one of the two ends the
 * map holds; the contributor's is `zoneComponent()` on `./contributions`.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, type ComponentType, type ReactNode } from 'react';
import type {
  AdminComponentFactory,
  AdminZoneName,
  AdminZoneProps,
} from '@endora-commerce/contracts';

import { ZoneContributionContext, type ZoneContributionInfo } from '../save-session/contribution-context.js';
import { EditorSectionChromeProvider, type EditorSectionChrome } from '../ui/editor-section.js';
import { useAdminZone } from './use-admin-zone.js';
import { ZoneErrorBoundary } from './ZoneErrorBoundary.js';

/**
 * One lazy component per factory, for the life of the page.
 *
 * Keyed on the **factory**, not on the mount: a zone's props object is written
 * as a literal at the call site and so has a new identity every render, and
 * memoising on it would build a new component type each time and remount the
 * contribution underneath the operator, losing any state it holds. The factory
 * is a field of a declaration the registry built once, so it is stable for as
 * long as the registry is — which is what makes a `WeakMap` the right lifetime
 * here rather than a `useMemo`.
 */
type ZoneComponentType = ComponentType<Record<string, unknown>>;

const lazyByFactory = new WeakMap<AdminComponentFactory, ZoneComponentType>();

/**
 * Exported module-internally for `useRecordTabZone`, which renders a record
 * tab's panel through the same cache — not part of the `./zones` barrel.
 */
export function lazyComponentFor(load: AdminComponentFactory): ZoneComponentType {
  const known = lazyByFactory.get(load);
  if (known !== undefined) return known;
  // The registry's factory is `{ default: unknown }` by construction — see the
  // note on `AdminComponentFactory` — and the assertion here is the courier's
  // end of the map, not a hole: `zoneComponent()` constrained the contributor's
  // export and this component's generic constrains the host's props against the
  // same `AdminZonePropsMap`.
  const built = lazy(async () => ({
    default: (await load()).default as ZoneComponentType,
  }));
  lazyByFactory.set(load, built);
  return built;
}

/** What became of a mount's contributions once none of them is still loading. */
export interface AdminZoneSettlement {
  /** The modules whose contribution could not be loaded or threw while rendering, in zone order. */
  readonly failed: readonly string[];
}

/**
 * Says that a contribution has rendered. It sits beside the contribution in the same `Suspense`,
 * and after it, so its effect runs once the chunk is there and after the contribution's own
 * effects — a save participant has registered by then.
 */
function Rendered({
  entryKey,
  settle,
}: {
  readonly entryKey: string;
  readonly settle: (key: string, outcome: 'rendered') => void;
}): null {
  useEffect(() => settle(entryKey, 'rendered'), [entryKey, settle]);
  return null;
}

export interface AdminZoneRenderProps<Z extends AdminZoneName> {
  readonly name: Z;
  readonly props: AdminZoneProps<Z>;
  /**
   * The zone panel frame (issue #1437, DS-03): how a contributed panel built on `EditorSection`
   * draws itself here. Omitted, it is a **section** of the host card the zone is mounted in —
   * no card in a card. `card` for a mount that stands at page level, between the host's own
   * cards, where each contribution is a card of its own. The contribution still decides
   * explicitly where it must (`<EditorSection chrome=…>`).
   */
  readonly chrome?: EditorSectionChrome;
  /**
   * Called when every visible contribution has rendered or failed — at once for a zone with none —
   * and again if that answer changes. For a host that must not act before a contribution has had
   * its say, such as a dialog that asks contributed questions: until then a contribution still
   * loading is invisible, and so is one that never arrives.
   */
  readonly onSettled?: (settlement: AdminZoneSettlement) => void;
}

/**
 * Render the zone `name` at this mount.
 *
 * ```tsx
 * <AdminZone name="product.editor.field.after" props={{ productId, fieldPath: 'name', languageCodes: LOCALES }} />
 * ```
 *
 * The name is a **string literal**, always (Z7).
 */
export function AdminZone<Z extends AdminZoneName>({
  name,
  props,
  chrome = 'section',
  onSettled,
}: AdminZoneRenderProps<Z>): ReactNode {
  const contributions = useAdminZone(name, props);
  // One entry per contribution, so a contributor added or removed by a presence
  // flip does not rebuild the others' component types.
  const rendered = useMemo(
    () =>
      contributions.map((contribution, index) => ({
        // A module may declare two contributions to one zone, so the key is
        // the module **and** its position in the ordered list, never the module
        // alone: two children under one key is a silent remount in React.
        key: `${contribution.module}:${index}`,
        module: contribution.module,
        // Feature 180 (research R8): which contribution is rendering, for a save participant
        // inside it — the registry's `module`, never a declared one.
        info: {
          module: contribution.module,
          zone: name,
          weight: contribution.weight,
          ...(contribution.requiredPermission === undefined
            ? {}
            : { requiredPermission: contribution.requiredPermission }),
        } satisfies ZoneContributionInfo,
        Component: lazyComponentFor(contribution.component),
      })),
    [contributions, name],
  );
  const outcomes = useRef(new Map<string, 'rendered' | 'failed'>());
  const reported = useRef<string | null>(null);
  const latest = useRef({ rendered, onSettled });
  latest.current = { rendered, onSettled };
  const report = useCallback((): void => {
    const current = latest.current;
    if (current.rendered.some((entry) => !outcomes.current.has(entry.key))) return;
    const failed = current.rendered
      .filter((entry) => outcomes.current.get(entry.key) === 'failed')
      .map((entry) => entry.module);
    const answer = JSON.stringify([current.rendered.map((entry) => entry.key), failed]);
    if (reported.current === answer) return;
    reported.current = answer;
    current.onSettled?.({ failed });
  }, []);
  const settle = useCallback(
    (key: string, outcome: 'rendered' | 'failed'): void => {
      outcomes.current.set(key, outcome);
      report();
    },
    [report],
  );
  useEffect(report, [report, rendered]);
  if (rendered.length === 0) return null;
  return (
    <EditorSectionChromeProvider chrome={chrome}>
      {rendered.map((entry) => (
        <ZoneErrorBoundary
          key={entry.key}
          module={entry.module}
          zone={name}
          onFailed={(): void => settle(entry.key, 'failed')}
        >
          {/* `null`, not a spinner: a contribution is an addition, and a chunk
              still in flight must not push the host's own content around or
              block it. */}
          <ZoneContributionContext.Provider value={entry.info}>
            <Suspense fallback={null}>
              <entry.Component {...(props as unknown as Record<string, unknown>)} />
              <Rendered entryKey={entry.key} settle={settle} />
            </Suspense>
          </ZoneContributionContext.Provider>
        </ZoneErrorBoundary>
      ))}
    </EditorSectionChromeProvider>
  );
}
