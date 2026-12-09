/**
 * The seam that carries the admin's module registry into the kit (feature 091,
 * P4a; Z6).
 *
 * The renderer is the kit's and not the admin application's, because a **host**
 * screen becomes a package: `catalog` hosts three zones and moves into
 * `packages/modules/catalog`, at which point `admin/src/lib/module-registry` is
 * unreachable to it. Routes and nav have no such problem — their one consumer
 * each is the application itself, for ever — which is why `registryRoutes()`
 * and `registryNavFor()` stay where they are and there is no
 * `registryZonesFor()` beside them.
 *
 * The registry itself stays the application's: it *is* module knowledge, and
 * `admin-kit-surface.md` R6 refuses module knowledge in the kit. So the kit
 * publishes a provider and holds no list — the entries arrive as a prop, from
 * the one place that has them.
 *
 * **Nothing here filters.** An operator's activation flip must take effect
 * without a rebuild (Principle XVII item 5, D-67/D-68 pointed at the frontend),
 * so presence is decided at enumeration in {@link useAdminZone} and never in
 * the registry or in this provider. The provider answers *"what could be
 * here"*.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type {
  AdminBlockContribution,
  AdminFieldBehaviour,
  AdminFieldContribution,
  AdminInputControlContribution,
  AdminZoneContribution,
} from '@endora-commerce/contracts';

/**
 * One module's zone contributions, keyed by the module that shipped them.
 *
 * The module id is the **entry's key** and never a field of a contribution
 * (D-142): an attribution a module can write is an attribution a module can get
 * wrong, and here getting it wrong would mean contributing under another
 * module's presence.
 */
export interface AdminZoneRegistryEntry {
  readonly moduleId: string;
  readonly zones: readonly AdminZoneContribution[];
}

/** A contribution with the module that shipped it. */
export interface OwnedZoneContribution extends AdminZoneContribution {
  readonly module: string;
}

/** A record-tab forward (RT17), with the module that shipped it. */
export interface OwnedForwardContribution extends OwnedZoneContribution {
  readonly forward: NonNullable<AdminZoneContribution['forward']>;
  readonly resolve: NonNullable<AdminZoneContribution['resolve']>;
}

/**
 * Whether a contribution is a record-tab forward (RT17) rather than a panel or a tab. Its
 * `component` is never rendered: the renderer draws the tabs of `forward.from` instead.
 */
export function isForwardContribution(contribution: OwnedZoneContribution): contribution is OwnedForwardContribution {
  return contribution.forward !== undefined && contribution.resolve !== undefined;
}

/**
 * An editor renderer for one Page Builder block, with the module that shipped
 * it (`specs/141-module-block-renderers/contracts/block-renderers.md` §5.1).
 *
 * `module` is the registry entry's key, exactly as for a zone — which is what
 * lets the reader refuse a block contributed under a name another module owns.
 */
export interface OwnedBlockContribution extends AdminBlockContribution {
  readonly module: string;
}

/**
 * A declared form's contributions — slot fields, input-control components and
 * field behaviours (`specs/193-admin-form-extensions/` `contracts/field-slots.md`
 * §1, `input-controls.md` §1, `field-rules.md` §4) — each with the module that
 * shipped it, the registry entry's key as for a zone (D-142).
 */
export interface OwnedFieldContribution extends AdminFieldContribution {
  readonly module: string;
}
export interface OwnedInputControlContribution extends AdminInputControlContribution {
  readonly module: string;
}
export interface OwnedFieldBehaviour extends AdminFieldBehaviour {
  readonly module: string;
}

/** The three lists a declared form reads, flattened in declaration order and unfiltered. */
export interface AdminFormContributions {
  readonly fields: readonly OwnedFieldContribution[];
  readonly controls: readonly OwnedInputControlContribution[];
  readonly fieldBehaviours: readonly OwnedFieldBehaviour[];
}

/**
 * Flattened contributions, in declaration order.
 *
 * `null` is the "no provider mounted" state and is distinct from "the provider
 * is mounted and every module contributes nothing": {@link useAdminZone} refuses
 * the first and returns an empty list for the second, because a host screen
 * rendering a zone outside the provider is a wiring defect and reporting it as
 * *"nobody contributed"* is the silent answer this estate refuses everywhere
 * else.
 */
const AdminContributionsContext = createContext<readonly OwnedZoneContribution[] | null>(null);

/**
 * The block contributions, flattened the same way and carried beside the zones
 * rather than in one value with them: a zone mount and an editor read different
 * populations, and one context would re-render every zone when neither changed.
 */
const AdminBlockContributionsContext = createContext<readonly OwnedBlockContribution[] | null>(
  null,
);

/**
 * The declared forms' contributions, carried beside the zones for the blocks'
 * reason: another population, read by other mounts. Unlike a zone, a declared
 * form outside the provider reads **none** — its declaration with no slot, no
 * module control and no behaviour — because a host that adopted a declared form
 * renders the same fields it rendered before, and a test of that host that
 * mounts no provider must keep passing unedited (WP-E's gate).
 */
const AdminFormContributionsContext = createContext<AdminFormContributions | null>(null);

const NO_FORM_CONTRIBUTIONS: AdminFormContributions = { fields: [], controls: [], fieldBehaviours: [] };

/** Raised when a zone is rendered outside {@link AdminContributionsProvider}. */
export class AdminContributionsUnavailableError extends Error {
  override readonly name = 'AdminContributionsUnavailableError';
}

export interface AdminContributionsProviderProps {
  /**
   * The generated registry — `MODULE_ADMIN_CONTRIBUTIONS`, whose entries carry
   * a whole `AdminContributions` each.
   *
   * Typed structurally over the one field this provider reads, so the admin can
   * hand its registry straight in and a test can hand in two lines.
   */
  readonly entries: readonly {
    readonly moduleId: string;
    readonly contributions: {
      readonly zones?: readonly AdminZoneContribution[];
      readonly blocks?: readonly AdminBlockContribution[];
      /** Feature 193: slot fields, control components and field behaviours. */
      readonly fields?: readonly AdminFieldContribution[];
      readonly controls?: readonly AdminInputControlContribution[];
      readonly fieldBehaviours?: readonly AdminFieldBehaviour[];
    };
  }[];
  readonly children: ReactNode;
}

/** Mounted once by the admin application, with its generated registry. */
export function AdminContributionsProvider({
  entries,
  children,
}: AdminContributionsProviderProps): ReactNode {
  const flattened = useMemo(
    (): readonly OwnedZoneContribution[] =>
      entries.flatMap((entry) =>
        (entry.contributions.zones ?? []).map(
          (zone): OwnedZoneContribution => ({ ...zone, module: entry.moduleId }),
        ),
      ),
    [entries],
  );
  const blocks = useMemo(
    (): readonly OwnedBlockContribution[] =>
      entries.flatMap((entry) =>
        (entry.contributions.blocks ?? []).map(
          (block): OwnedBlockContribution => ({ ...block, module: entry.moduleId }),
        ),
      ),
    [entries],
  );
  const forms = useMemo(
    (): AdminFormContributions => ({
      fields: entries.flatMap((entry) =>
        (entry.contributions.fields ?? []).map((field): OwnedFieldContribution => ({ ...field, module: entry.moduleId })),
      ),
      controls: entries.flatMap((entry) =>
        (entry.contributions.controls ?? []).map(
          (control): OwnedInputControlContribution => ({ ...control, module: entry.moduleId }),
        ),
      ),
      fieldBehaviours: entries.flatMap((entry) =>
        (entry.contributions.fieldBehaviours ?? []).map(
          (behaviour): OwnedFieldBehaviour => ({ ...behaviour, module: entry.moduleId }),
        ),
      ),
    }),
    [entries],
  );
  return (
    <AdminContributionsContext.Provider value={flattened}>
      <AdminBlockContributionsContext.Provider value={blocks}>
        <AdminFormContributionsContext.Provider value={forms}>{children}</AdminFormContributionsContext.Provider>
      </AdminBlockContributionsContext.Provider>
    </AdminContributionsContext.Provider>
  );
}

/**
 * The declared forms' contributions, unfiltered — the presence and permission
 * filter is the declared form's, decided before any chunk is loaded, as
 * `useAdminZone`'s is. With no provider mounted: none (see the context's note).
 */
export function useAdminFormContributions(): AdminFormContributions {
  return useContext(AdminFormContributionsContext) ?? NO_FORM_CONTRIBUTIONS;
}

/**
 * Every block contribution the provider carries, unfiltered.
 *
 * Internal to the `./zones` subpath, for {@link useAdminContributions}'s
 * reason: the presence filter is `useBlockContributions`', and a second
 * consumer of the raw list is a second place it could be forgotten.
 */
export function useAdminBlockContributions(): readonly OwnedBlockContribution[] {
  const value = useContext(AdminBlockContributionsContext);
  if (value === null) {
    throw new AdminContributionsUnavailableError(
      'A Page Builder editor was rendered outside <AdminContributionsProvider>. The admin ' +
        'application mounts it once, with MODULE_ADMIN_CONTRIBUTIONS; a test rendering an ' +
        'editor mounts it with the contributions under assertion. Reporting "no module ' +
        'contributes a renderer" here would make a wiring defect indistinguishable from an ' +
        'empty registry.',
    );
  }
  return value;
}

/**
 * Every contribution the provider carries, unfiltered and unordered.
 *
 * Internal to the `./zones` subpath: the filtering and the ordering are
 * {@link useAdminZone}'s, and a second consumer of the raw list is a second
 * place the presence rule could be forgotten.
 */
export function useAdminContributions(): readonly OwnedZoneContribution[] {
  const value = useContext(AdminContributionsContext);
  if (value === null) {
    throw new AdminContributionsUnavailableError(
      'A zone was rendered outside <AdminContributionsProvider>. The admin application ' +
        'mounts it once, with MODULE_ADMIN_CONTRIBUTIONS; a test rendering a host screen ' +
        'mounts it with the contributions under assertion. Reporting "nobody contributed" ' +
        'here would make a wiring defect indistinguishable from an empty registry.',
    );
  }
  return value;
}
