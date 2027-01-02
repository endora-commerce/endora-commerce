import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminActionView,
  ModuleActionAudience,
  AdminI18nTranslatePort,
  KnownIconName,
  PermissionReadPort,
  SurfaceFlags,
  SurfaceFlagsReadPort,
  SurfaceSettingCondition,
  TranslateOptions,
  TranslationLanguage,
  TranslationsChangedEventPayload,
} from '@endora-commerce/contracts';
import {
  LANGUAGE_FALLBACK,
  ModuleActionAudienceSchema,
  parseBundleKeywords,
  surfaceConditionHolds,
} from '@endora-commerce/contracts';
import { inProcessCaches } from '@endora-commerce/platform/kernel';

/**
 * Admin Actions Service — feature 020.
 *
 * Reads this module's own `module_actions`, drops every row whose module is
 * not effectively present, resolves label/description keys via the feature 019
 * i18n resolver, filters by the operator's permissions, sorts by
 * `(weight asc, locale-aware label asc)`, and caches the result in an
 * in-process `Map` keyed by `(language, permissionFingerprint)`.
 *
 * **Presence is one question with one answer, asked through the probe** (issue
 * #187, feature 080). The row filter used to resolve only the *operator* axis
 * that way; platform availability came from a knex
 * `join('module_registrations as r', …).where('r.state', 'installed')` — a
 * cross-module SQL reach into a kernel-owned table, and the only place in the
 * tree where a presence gate went to the database for an answer every other
 * gate reads out of `effectiveState`. Nothing had to be published to close it:
 * `ModulePresenceState` has carried `platformAvailable` beside
 * `operatorActivated` since feature 073, and both composition roots already
 * build this module's probe off exactly that object.
 *
 * What the join cost while it stood was a **live disagreement**, not
 * untidiness. `registryCache.refreshFromDb` is a PostgreSQL round-trip behind
 * every state change, so for the length of it the join answered the new state
 * and every gated route answered the old one — the palette advertising an
 * action whose route replies 503, and hiding one the route would still serve.
 * Reading both axes from the combiner makes the palette wrong exactly when the
 * routes are, which is the only kind of agreement a cache can offer.
 *
 * **Two things drop that cache, and neither subsumes the other** (issue #225,
 * D-174):
 *
 *  - the presence **version** the snapshot was built under, compared on every
 *    read. This is what keeps the snapshot from outliving the presence it was
 *    built from: a state-change notification announces a change whose effect on
 *    the platform's presence cache is still a PostgreSQL round-trip away, so a
 *    snapshot rebuilt on the notification alone is rebuilt from the
 *    *pre-change* activation map and then kept until the next one — which is
 *    the defect this comparison closes. Being a pull, it depends on no
 *    subscriber and on no registration order.
 *  - the platform's **module-state notification**, which drops every snapshot
 *    eagerly. It covers the inputs the version cannot see, and cannot see
 *    structurally: the version is a content hash of the two presence axes, so
 *    an install that rewrites this module's `module_actions` rows or another
 *    module's translation bundles leaves it exactly where it was. It also drops
 *    a stale snapshot a few milliseconds earlier in the common case.
 *
 * That second half is **cross-process by construction** — an operator flips a
 * module in one process and every API and worker process has to hear it — and
 * this module names none of its machinery. It registers its cache as an
 * `InProcessCacheLayer` that follows module state; the platform's own
 * subscriber, in this process, drops it on receipt. Naming the Redis channel
 * here (as this file used to) made a transport detail this module's business,
 * for a payload it never read.
 *
 * **A third drops it: an operator's translation override** (spec 206, FR-055).
 * Neither of the two above moves when an administrator edits a label on
 * Settings → Translations, so `_i18n` announces `i18n.translations.changed` in
 * every process and {@link AdminActionsService.onTranslationsChanged} drops the
 * snapshots of the language that changed — every language when it is English,
 * which every other language falls back to key by key. The palette is an admin
 * surface and reads instance wording only (research R16), so a channel change
 * and a storefront change leave it alone; the lookups name instance scope
 * explicitly, because a cached palette must never hold another reader's text.
 */

/** Every palette lookup is instance wording (spec 206, FR-008: an admin surface). */
const INSTANCE_WORDING: TranslateOptions = { channel: null };

interface ModuleActionRow {
  module_id: string;
  action_id: string;
  label_key: string;
  description_key: string | null;
  icon: string;
  target_route: string;
  /**
   * Issue #3451 — the codes, any one of which offers the action; `null` when
   * ungated. Typed `unknown` beside that because it is read closed on doubt
   * ({@link offeredTo}), not trusted.
   */
  required_permissions: unknown;
  keywords: string[];
  keywords_key: string | null;
  weight: number;
  version: string | number;
  /** T057 — `{ code, equals }` or `null`; absent on a row read before the column existed. */
  when_setting?: SurfaceSettingCondition | string | null;
  /** Issue #3964 — `'all-customers'` or `null`; any other value hides the action. */
  audience?: string | null;
}

export interface AdminActionsServiceDeps {
  em: () => EntityManager;
  /**
   * `_i18n`'s resolver and `admin_roles`' permission read, both as the contract
   * types those modules publish rather than their service classes (feature 075,
   * Phase C). What this service asks for is two methods — resolve a string,
   * list an operator's permissions — where the classes brought bundle
   * installation, coverage snapshots and role administration across the
   * boundary with them.
   */
  i18nService: AdminI18nTranslatePort;
  /** Only the permission list is read here, so only that much is asked for. */
  permissionService: Pick<PermissionReadPort, 'listPermissions'>;
  log?: { info(msg: string): void; warn(msg: string): void };
  /**
   * Feature 073 / issue #225 / issue #187 — **both** presence axes and the
   * generation the readings came from, injected as one value.
   *
   * The platform axis joined this module's rows to `module_registrations` until
   * feature 080's ledger sweep. It reads through the probe now, from the same
   * `effectiveState` projection the operator axis has always come from, so the
   * palette cannot disagree with the route gates about a module it advertises.
   *
   * Injected rather than read from the lifecycle singleton so this service
   * stays constructible without a warmed process cache — a test that drives
   * presence must be able to hand over the presence it is driving rather than
   * reach for a process-wide seam.
   *
   * The readings and the version travel together, in one object, because a
   * composition that supplied the first without the second would cache an
   * answer it can never drop — and there are two composition roots to keep in
   * step. Omitted ⇒ every module reads as present and the version never moves,
   * which is the behaviour of an unwired composition, not a fall-open: there is
   * no presence state to resolve at all.
   */
  presence?: ModulePresenceProbe;
  /**
   * `specs/209-quote-led-crm/` T057 — the surface flags an action's `whenSetting` is judged
   * against, read per request (never cached: a settings write in another process drops no
   * snapshot here). Omitted, or a failed read ⇒ every flag is judged by its declared default,
   * `false` (`surfaceConditionHolds`): an action conditioned on `equals: false` is served as before
   * the flag existed, one conditioned on `equals: true` is hidden — as the admin judges them.
   */
  surfaceFlags?: SurfaceFlagsReadPort;
  /**
   * Issue #3964 — whether the requesting administrator sees every customer (their customer reach
   * is not restricted), read on every request that serves an action with an `audience`, never
   * cached: an administrator's reach moves without their permissions moving. The composition
   * answers it from the request's tenant scope, as the routes such an action leads to do.
   * Omitted, or a read that throws ⇒ the reach is unknown, and every action with an audience is
   * left out; the actions without one are served as before.
   */
  seesEveryCustomer?: () => boolean;
  /** The clock the cache's time to live is read against; `Date.now` by default. */
  now?: () => number;
}

/**
 * How long a palette snapshot is served before it is rebuilt (spec 206, WP-6
 * review): a backstop for a change announcement this process never heard —
 * the drops above are what keep it right, this only bounds how wrong it can be.
 */
export const ADMIN_ACTIONS_CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedPalette {
  readonly snapshot: CachedSnapshot;
  readonly expiresAt: number;
}

/**
 * Module presence, as this service consumes it: both axes and the generation
 * the two readings came from.
 *
 * Both composition roots build it off `effectiveState`, which is where all
 * three are already one object; stating them together here is what stops a
 * root from wiring one reading without the others.
 *
 * The two axes stay **separate methods** rather than collapsing into
 * `effectiveState.isPresent`, and the reason is the tri-state the combiner
 * itself keeps: a module the deployment does not ship and a module the operator
 * switched off are one answer to the palette and two different sentences on
 * `/platform/modules`, so a probe that could only say "absent" would be a
 * narrower value than the object both roots already hold. The conjunction is
 * applied here, at the row filter, and nowhere else.
 */
export interface ModulePresenceProbe {
  /**
   * Is this module installed and enabled on this deployment?
   *
   * The composition roots answer it `false` for a module id the registry and
   * the manifests both know nothing about, which is what keeps an orphan
   * `module_actions` row — a module uninstalled without its rows being reaped —
   * out of the palette. That used to fall out of the `module_registrations`
   * join having no row to match.
   */
  isPlatformAvailable(moduleId: string): boolean;
  /** Is this module activated by the operator? */
  isActivated(moduleId: string): boolean;
  /**
   * Generation of the presence the two readings above answer from. Changes when
   * a refresh installs presence that differs from the presence before it.
   */
  version(): number;
}

export interface ListVisibleResult {
  actions: AdminActionView[];
  registryVersion: number;
}

/**
 * The snapshot this service caches per `(language, permissions)`: each visible action with the
 * surface condition it carries. The condition stays here — it is not part of
 * `AdminActionView` — and is judged on every read against the flags of that moment.
 */
interface CachedSnapshot {
  entries: {
    view: AdminActionView;
    whenSetting: SurfaceSettingCondition | null;
    /** Issue #3964 — `'all-customers'`, `null`, or `'unknown'` for a stored value this host does not know. */
    audience: ModuleActionAudience | 'unknown' | null;
  }[];
  registryVersion: number;
}

/**
 * Namespace this module's palette snapshot is registered under.
 *
 * Deliberately **not** in `CACHE_NAMESPACES` (the `settings` module's operator
 * "clear cache" surface): this layer owns no Redis keys, and the palette is
 * rebuilt from PostgreSQL on the next read anyway. The registration exists for
 * the module-state notification alone.
 */
export const ADMIN_ACTIONS_CACHE_NAMESPACE = 'admin_actions';

export class AdminActionsService {
  private readonly em: () => EntityManager;
  private readonly i18nService: AdminI18nTranslatePort;
  private readonly permissionService: Pick<PermissionReadPort, 'listPermissions'>;
  private readonly presence: ModulePresenceProbe;
  private readonly surfaceFlags: SurfaceFlagsReadPort | undefined;
  private readonly seesEveryCustomer: (() => boolean) | undefined;
  private readonly log: { info(msg: string): void; warn(msg: string): void };
  private readonly cache = new Map<string, CachedPalette>();
  /**
   * Moves on every drop. A build records it before it reads and stores its
   * result only if it has not moved, so a build that a change overtook — the
   * override committed between its lookups and its store — is served once and
   * never kept (spec 206, WP-6 review).
   */
  private generation = 0;
  private readonly now: () => number;
  /** Presence generation every snapshot currently in {@link cache} was built under. */
  private cachedPresenceVersion: number;
  /** Counts service work so tests can assert cache hits / misses. */
  public stats = { dbHits: 0, cacheHits: 0, invalidations: 0 };
  private readonly unregisterCacheLayer: () => void;

  constructor(deps: AdminActionsServiceDeps) {
    this.em = deps.em;
    this.i18nService = deps.i18nService;
    this.permissionService = deps.permissionService;
    this.now = deps.now ?? Date.now;
    this.presence = deps.presence ?? {
      isPlatformAvailable: (): boolean => true,
      isActivated: (): boolean => true,
      version: (): number => 0,
    };
    this.cachedPresenceVersion = this.presence.version();
    this.surfaceFlags = deps.surfaceFlags;
    this.seesEveryCustomer = deps.seesEveryCustomer;
    this.log = deps.log ?? { info: () => {}, warn: (m) => console.warn(m) };

    // D-174 — this process's palette snapshot, announced to the platform so its
    // module-state subscriber can drop it. Unconditional: the registry is
    // process-local and a drop costs a `Map.clear()`, so there is nothing for a
    // composition to get wrong by omission. A second composition in the same
    // process (the harness builds one per test file) replaces the entry.
    this.unregisterCacheLayer = inProcessCaches.register(
      ADMIN_ACTIONS_CACHE_NAMESPACE,
      {
        invalidateAll: async (): Promise<number> => {
          this.invalidate();
          // No shared layer: this cache is a `Map`, so no Redis key was deleted
          // and the operator-facing count this return value feeds is zero.
          return 0;
        },
      },
      { invalidateOnModuleStateChange: true },
    );
  }

  /**
   * Withdraw this service's cache layer from the process registry. Production
   * holds it until process exit; a test that builds a service per case releases
   * it so the registry names a live cache rather than a discarded one.
   */
  dispose(): void {
    this.unregisterCacheLayer();
  }

  /**
   * Drop every cached snapshot. Called by the registered cache layer above and
   * by the presence-version comparison in {@link listVisibleForOperator}.
   */
  invalidate(): void {
    this.generation += 1;
    this.cache.clear();
    this.stats.invalidations += 1;
  }

  /**
   * Spec 206 (FR-055) — an override changed wording somewhere. Drops the
   * snapshots it can have made stale: the language's own, or every language's
   * for English, and everything for a full drop (`scope: 'all'`). Ignores a
   * channel-scope change and a storefront change, which no palette text is
   * read from.
   */
  onTranslationsChanged(change: TranslationsChangedEventPayload): void {
    if (change.scope === 'all') {
      this.invalidate();
      return;
    }
    if (change.surface !== 'platform' || change.scope !== 'instance') return;
    if (change.language === LANGUAGE_FALLBACK) {
      this.invalidate();
      return;
    }
    const prefix = `${change.language}::`;
    this.generation += 1;
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
    this.stats.invalidations += 1;
  }

  /**
   * List the actions an operator may see in the command palette.
   *
   * Permissions are loaded via the admin_roles `PermissionService`. The
   * action filter is the admin's `hasAnyPermission()` over the action's codes:
   * `*` in the operator's role grants everything; otherwise at least one of the
   * action's `requiredPermission` codes (if any) must be in the role's array, and
   * a stored gate that cannot be read hides the action (issue #3451). An action
   * with an `audience` is then judged per request against the administrator's
   * customer reach (issue #3964).
   */
  async listVisibleForOperator(args: {
    language: TranslationLanguage;
    adminUserId: string;
  }): Promise<ListVisibleResult> {
    // Issue #225 — before anything is served from the snapshot, ask whether the
    // presence it was built from is still the presence being answered. A read
    // that landed while `registryCache.refreshFromDb` was in flight built its
    // snapshot from the pre-refresh maps; the version moves when that refresh
    // lands, and this is where the snapshot goes with it. The number is recorded
    // *before* the rebuild below, so a refresh completing while that rebuild is
    // running is caught by the next read rather than becoming permanent.
    const presenceVersion = this.presence.version();
    if (presenceVersion !== this.cachedPresenceVersion) {
      this.cachedPresenceVersion = presenceVersion;
      this.invalidate();
    }

    const generation = this.generation;
    const permissions = await this.permissionService.listPermissions(args.adminUserId);
    const fingerprint = fingerprintPermissions(permissions);
    const cacheKey = `${args.language}::${fingerprint}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > this.now()) {
      this.stats.cacheHits += 1;
      return this.judgeSurfaceConditions(cached.snapshot);
    }

    this.stats.dbHits += 1;
    // This module's own table and nothing else. Presence is decided below,
    // against the probe, for both axes at once.
    const rows = await this.em().execute<ModuleActionRow[]>(
      `select "a"."module_id", "a"."action_id", "a"."label_key", "a"."description_key", "a"."icon",
              "a"."target_route", "a"."required_permissions", "a"."keywords", "a"."keywords_key",
              "a"."weight", "a"."version", "a"."when_setting", "a"."audience"
         from "module_actions" as "a"`,
    );

    const visible: ModuleActionRow[] = [];
    for (const row of rows) {
      // Constitution XVII — effective presence is the conjunction of the two
      // axes, and both are asked here so neither can be forgotten by one of
      // them moving. A palette that advertises an absent module's action leads
      // an operator straight to a 503, which is the same defect as an
      // unfiltered sidebar; one that hides a present module's action is the
      // same defect wearing the other sign.
      if (!this.presence.isPlatformAvailable(row.module_id)) continue;
      if (!this.presence.isActivated(row.module_id)) continue;
      if (offeredTo(row.required_permissions, permissions)) visible.push(row);
    }

    let registryVersion = 0;
    const collator = new Intl.Collator(args.language, {
      sensitivity: 'base',
      numeric: true,
    });

    const resolved: CachedSnapshot['entries'] = [];
    for (const row of visible) {
      const v = Number(row.version);
      if (v > registryVersion) registryVersion = v;
      const label = await this.i18nService.translate(
        row.module_id,
        row.label_key,
        args.language,
        undefined,
        INSTANCE_WORDING,
      );
      let description: string | null = null;
      if (row.description_key) {
        const resolvedDescription = await this.i18nService.translate(
          row.module_id,
          row.description_key,
          args.language,
          undefined,
          INSTANCE_WORDING,
        );
        // The resolver returns `${moduleId}.${key}` as a placeholder when
        // the key is missing — surface that as `null` rather than a
        // raw-key string in the description slot.
        description =
          resolvedDescription === `${row.module_id}.${row.description_key}`
            ? null
            : resolvedDescription;
      }
      resolved.push({
        view: {
          moduleId: row.module_id,
          actionId: row.action_id,
          label,
          description,
          icon: row.icon as KnownIconName,
          targetRoute: row.target_route,
          keywords: await this.keywordsOf(row, args.language),
          weight: row.weight,
        },
        whenSetting: parseCondition(row.when_setting),
        audience: parseAudience(row.audience),
      });
    }

    resolved.sort((a, b) => {
      if (a.view.weight !== b.view.weight) return a.view.weight - b.view.weight;
      return collator.compare(a.view.label, b.view.label);
    });

    const snapshot: CachedSnapshot = { entries: resolved, registryVersion };
    // A drop since this build began means what it read may be stale: answer
    // it, keep nothing.
    if (generation === this.generation) {
      this.cache.set(cacheKey, { snapshot, expiresAt: this.now() + ADMIN_ACTIONS_CACHE_TTL_MS });
    }
    return this.judgeSurfaceConditions(snapshot);
  }

  /**
   * `specs/209-quote-led-crm/` T057 — drop every action whose `whenSetting` does not hold under
   * the surface flags read now. The flags are read only when some action is conditioned, and a
   * read that fails is logged with its full error and treated as "no flag": each flag is judged by
   * its declared default (`false`), which serves the `equals: false` actions and hides the
   * `equals: true` ones. Issue #3964 — then drop every action with an `audience` the
   * administrator's customer reach, read now, does not meet ({@link readReach}).
   */
  private async judgeSurfaceConditions(snapshot: CachedSnapshot): Promise<ListVisibleResult> {
    const conditioned = snapshot.entries.some((entry) => entry.whenSetting !== null);
    let flags: Readonly<SurfaceFlags> = {};
    if (conditioned && this.surfaceFlags !== undefined) {
      try {
        flags = await this.surfaceFlags.read();
      } catch (err) {
        this.log.warn(
          `[admin_actions] the surface flags could not be read; every action conditioned on one is judged by the flag's default (false): ${
            err instanceof Error ? (err.stack ?? err.message) : String(err)
          }`,
        );
      }
    }
    const everyCustomer = snapshot.entries.some((entry) => entry.audience !== null) ? this.readReach() : false;
    return {
      actions: snapshot.entries
        .filter((entry) => surfaceConditionHolds(entry.whenSetting, flags))
        .filter((entry) => entry.audience === null || (entry.audience === 'all-customers' && everyCustomer))
        .map((entry) => entry.view),
      registryVersion: snapshot.registryVersion,
    };
  }

  /**
   * Issue #3964 — whether the requesting administrator sees every customer. Unwired, or a read
   * that throws, answers `false`, logged with the full error: an action for administrators who see
   * every customer is never offered on a reach this service could not read.
   */
  private readReach(): boolean {
    if (this.seesEveryCustomer === undefined) return false;
    try {
      return this.seesEveryCustomer() === true;
    } catch (err) {
      this.log.warn(
        `[admin_actions] the administrator's customer reach could not be read; every action for administrators who see every customer is left out: ${
          err instanceof Error ? (err.stack ?? err.message) : String(err)
        }`,
      );
      return false;
    }
  }

  /**
   * Issue #560 — the manifest's `keywords`, which match in every language,
   * followed by the words the action's `keywordsKey` resolves to in `language`
   * (the resolver falls back to English), de-duplicated. A key that resolves to
   * the `moduleId.key` placeholder contributes nothing, as a missing
   * `descriptionKey` does above.
   */
  private async keywordsOf(row: ModuleActionRow, language: TranslationLanguage): Promise<string[]> {
    const declared = Array.isArray(row.keywords) ? row.keywords : [];
    if (!row.keywords_key) return declared;
    const value = await this.i18nService.translate(row.module_id, row.keywords_key, language, undefined, INSTANCE_WORDING);
    if (value === `${row.module_id}.${row.keywords_key}`) return declared;
    return [...new Set([...declared, ...parseBundleKeywords(value)])];
  }
}

/**
 * Issue #3451 — whether an action whose stored gate is `stored` is offered to an
 * operator holding `permissions`: SQL `null` is ungated (and only it — a row
 * whose field is absent is not), and a non-empty list of
 * codes offers it to a holder of `'*'` or of any one listed code. Anything else —
 * an empty list, a non-list, a list holding something other than a non-empty
 * string, text that is not such a list — is read **closed**, for every
 * operator: a gate this service cannot read is never no gate.
 */
function offeredTo(stored: unknown, permissions: readonly string[]): boolean {
  if (stored === null) return true;
  let value: unknown = stored;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return false;
    }
  }
  if (!Array.isArray(value) || value.length === 0) return false;
  if (!value.every((code): code is string => typeof code === 'string' && code.length > 0)) return false;
  return permissions.includes('*') || value.some((code) => permissions.includes(code));
}

/**
 * A stored `when_setting`, read forgivingly: the driver hands `jsonb` back parsed, a raw string
 * is parsed here, and anything that is not `{ code: string, equals: boolean }` is kept as a
 * condition no flag can meet — `equals: true` on a code no flag has, which holds under no flags
 * because an unknown flag reads as `false` — so a malformed condition hides its action.
 */
function parseCondition(value: ModuleActionRow['when_setting']): SurfaceSettingCondition | null {
  if (value == null) return null;
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
  }
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    typeof (parsed as { code?: unknown }).code === 'string' &&
    typeof (parsed as { equals?: unknown }).equals === 'boolean'
  ) {
    return { code: (parsed as { code: string }).code, equals: (parsed as { equals: boolean }).equals };
  }
  return { code: '', equals: true };
}

/**
 * Issue #3964 — a stored `audience`: `null` (or absent, on a row read before the column existed)
 * for an action offered by permission alone, a value of {@link ModuleActionAudienceSchema}, or
 * `'unknown'` for anything else — a value written by a newer release — which no administrator
 * is offered.
 */
function parseAudience(value: unknown): ModuleActionAudience | 'unknown' | null {
  if (value == null) return null;
  const known = ModuleActionAudienceSchema.safeParse(value);
  return known.success ? known.data : 'unknown';
}

/**
 * Stable hash of an operator's permission set. Sorting first makes the
 * fingerprint independent of insertion order; sha1 keeps the cache key
 * compact while making collisions astronomically unlikely.
 */
export function fingerprintPermissions(permissions: readonly string[]): string {
  const sorted = [...permissions].sort();
  return createHash('sha1').update(sorted.join('\0')).digest('hex').slice(0, 16);
}
