/**
 * `@endora-commerce/admin-kit/zones` — the **host's** side of a zone (feature
 * 091, P4a; Z6).
 *
 * `AdminContributionsProvider` is mounted once by
 * the admin application with its generated registry; `useAdminZone(name, props)`
 * is the primitive — the visible, matched, ordered contributions for one mount;
 * `<AdminZone name props />` is the common case, rendering them all with an
 * error boundary and a `Suspense` each; `<RouteTabsZone name props />` is the
 * one place a zone is a **tab strip**, where the count decides whether the
 * strip exists at all (feature 091, P4d); `useRecordTabZone(name, props)` is
 * the host's end of a **record-tab zone**, whose contributions are whole tabs
 * of the host's own `RecordTabs` (`specs/183-record-tab-contributions/`).
 *
 * **A separate subpath from `./contributions`, and the split is deliberate.**
 * `./contributions` is the contributor's side and is data-only — a module's
 * `src/admin/index.ts` imports it — while this subpath renders React. One
 * subpath would let a declaration file import a component, which R2 of
 * `admin-contribution.md` exists to prevent.
 *
 * The barrel is **explicit and holds no `export *`**, per
 * `admin-kit-surface.md` R2.
 */
export { AdminZone } from './AdminZone.js';
export type { AdminZoneRenderProps, AdminZoneSettlement } from './AdminZone.js';
export { RouteTabsZone } from './RouteTabsZone.js';
export type { RouteTabsZoneProps } from './RouteTabsZone.js';
export {
  AdminContributionsProvider,
  AdminContributionsUnavailableError,
  useAdminContributions,
  useAdminFormContributions,
} from './AdminContributionsProvider.js';
export type {
  AdminContributionsProviderProps,
  AdminFormContributions,
  OwnedFieldBehaviour,
  OwnedFieldContribution,
  OwnedInputControlContribution,
  AdminZoneRegistryEntry,
  OwnedBlockContribution,
  OwnedForwardContribution,
  OwnedZoneContribution,
} from './AdminContributionsProvider.js';
export { selectBlockContributions, useBlockContributions } from './use-block-contributions.js';
export type { BlockContributionContext } from './use-block-contributions.js';
export { matchesZoneProps, selectZoneContributions, useAdminZone } from './use-admin-zone.js';
export { useRecordTabZone } from './use-record-tab-zone.js';
export type { RecordTabZone, RecordTabZoneItem, RecordTabZoneOptions } from './use-record-tab-zone.js';
export { ZoneErrorBoundary } from './ZoneErrorBoundary.js';
export type { ZoneErrorBoundaryProps } from './ZoneErrorBoundary.js';
