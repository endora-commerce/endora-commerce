import {
  PLURAL_CATEGORIES,
  TRANSLATION_OVERRIDE_STATUSES,
  isSourcePluralGroup,
  parseMessage,
  requiredCategories,
  splitPluralKey,
  type ExportTranslationsQuery,
  type ListTranslationsQuery,
  type TranslationBundleEntries,
  type TranslationEntry,
  type TranslationForms,
  type TranslationLayer,
  type TranslationOverrideStatus,
  type TranslationRow,
  type TranslationScope,
  type TranslationShape,
  type TranslationSource,
  type TranslationSurface,
} from '@endora-commerce/contracts';
import {
  isOverrideApplied,
  languageChain,
  pluralUnitOf,
  resolveTranslation,
  type LanguageLayers,
  type OverrideLayer,
  type StoredOverride,
} from './translation-resolver.js';

/**
 * Spec 206 WP-3 (FR-012, FR-020, FR-021, FR-022, FR-043) — what the editor
 * reads: the catalogue of every present module's keys, one row per key with
 * its text per shown language at the requested scope, one key's full entry,
 * and the completeness summary.
 *
 * The keys are the English bundles' (`contracts/http-api.md` § *Admin — the
 * editor*): a plural group is one row under its base key (the ruling on
 * #2432), a module that is off has none. Bundles and overlay files come from
 * the per-process snapshot; override rows are read for each request, so a
 * row's `revision` is the one an update must name.
 */

/** One override row, as the catalogue reads it. */
export interface CatalogueOverrideRow {
  readonly id: string;
  readonly namespace: string;
  readonly key: string;
  readonly language: string;
  readonly salesChannelId: string | null;
  readonly shape: TranslationShape;
  readonly forms: Readonly<Record<string, string>>;
  readonly status: TranslationOverrideStatus;
  readonly revision: number;
  /** The inherited text the row was saved (or last reviewed) over. */
  readonly baseFormsAtSave: Readonly<Record<string, string>> | null;
}

/**
 * Which rows to read: `channel: null` — instance rows; a channel id — instance
 * rows and that channel's; `'all'` — every scope.
 */
export interface CatalogueOverrideFilter {
  readonly namespace?: string;
  readonly key?: string;
  readonly channel: null | 'all' | string;
}

export interface CatalogueLanguageSnapshot {
  readonly bundles: ReadonlyMap<string, TranslationBundleEntries>;
  readonly overlay: ReadonlyMap<string, TranslationBundleEntries>;
  /**
   * Who wrote each overlay key: namespace → key → overlay module id.
   * Absent when the writer was not recorded. The catalogue then omits `moduleId`.
   */
  readonly overlayOwners?: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

export interface TranslationCatalogueDeps {
  /**
   * Which surface this catalogue answers (spec 206 WP-7): `platform` — module
   * bundles, by module id; `storefront` — the storefront catalogue, one
   * namespace `storefront`. Default `platform`.
   */
  readonly surface?: TranslationSurface;
  /** The owner bundles and overlay files of a language (the snapshot store). */
  readonly snapshot: (language: string) => Promise<CatalogueLanguageSnapshot>;
  /** Whether a module's keys are served (both presence axes). */
  readonly isPresent: (namespace: string) => boolean;
  /** The enabled translation languages, in display order. */
  readonly enabledLanguages: () => readonly string[];
  readonly readOverrides: (filter: CatalogueOverrideFilter) => Promise<CatalogueOverrideRow[]>;
}

/** A key of the catalogue: its base key, shape and English defaults. */
export interface CatalogueKey {
  readonly namespace: string;
  readonly key: string;
  readonly shape: TranslationShape;
}

export interface TranslationListPage {
  readonly items: TranslationRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface TranslationEntryQuery {
  readonly surface: TranslationSurface;
  readonly namespace: string;
  readonly key: string;
  readonly scope: TranslationScope;
}

export interface TranslationLanguageSummary {
  readonly language: string;
  readonly completeness: {
    readonly overall: number;
    readonly bySurface: Partial<Record<TranslationSurface, number>>;
    readonly byModule: Record<string, number>;
  };
  readonly statusCounts: Record<TranslationOverrideStatus, number>;
}

/** A language's summary with the counts behind its ratios. */
export interface CountedLanguageSummary extends TranslationLanguageSummary {
  readonly keyCount: number;
  readonly translatedCount: number;
}

/**
 * One summary over several surfaces (spec 206 WP-7): `overall` over every
 * key of every surface, `bySurface` one entry each, modules and status counts
 * side by side (a module id is never `storefront`'s namespace).
 */
export function mergeLanguageSummaries(
  surfaces: ReadonlyArray<readonly CountedLanguageSummary[]>,
): { languages: TranslationLanguageSummary[] } {
  const byLanguage = new Map<string, CountedLanguageSummary[]>();
  for (const summaries of surfaces) {
    for (const summary of summaries) {
      const list = byLanguage.get(summary.language) ?? [];
      list.push(summary);
      byLanguage.set(summary.language, list);
    }
  }
  const languages: TranslationLanguageSummary[] = [];
  for (const [language, parts] of byLanguage) {
    let keys = 0;
    let translated = 0;
    const bySurface: Partial<Record<TranslationSurface, number>> = {};
    const byModule: Record<string, number> = {};
    const statusCounts = Object.fromEntries(TRANSLATION_OVERRIDE_STATUSES.map((status) => [status, 0])) as Record<
      TranslationOverrideStatus,
      number
    >;
    for (const part of parts) {
      keys += part.keyCount;
      translated += part.translatedCount;
      Object.assign(bySurface, part.completeness.bySurface);
      Object.assign(byModule, part.completeness.byModule);
      for (const status of TRANSLATION_OVERRIDE_STATUSES) statusCounts[status] += part.statusCounts[status];
    }
    languages.push({ language, completeness: { overall: ratio(translated, keys), bySurface, byModule }, statusCounts });
  }
  return { languages };
}

type Forms = Readonly<Record<string, string>>;

/** Override rows of one scope, by namespace, language and base key. */
type OverrideIndex = Map<string, Map<string, Map<string, CatalogueOverrideRow>>>;

interface Loaded {
  readonly snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>;
  readonly instance: OverrideIndex;
  /** The requested channel's rows; empty at the instance scope. */
  readonly channel: OverrideIndex;
}

const LAYER_ORDER: readonly ('channel' | 'instance' | 'overlay' | 'default')[] = [
  'channel',
  'instance',
  'overlay',
  'default',
];

export class TranslationCatalogue {
  readonly surface: TranslationSurface;

  constructor(private readonly deps: TranslationCatalogueDeps) {
    this.surface = deps.surface ?? 'platform';
  }

  /** The rows of the list, filtered, searched and paged (FR-020, FR-021). */
  async list(query: ListTranslationsQuery): Promise<TranslationListPage> {
    const rows = await this.filtered(query, true);
    const start = (query.page - 1) * query.pageSize;
    return {
      items: rows.slice(start, start + query.pageSize).map((entry) => entry.row),
      total: rows.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /**
   * Every row of the filtered list, unpaged, each with the English defaults
   * of its key — what the CSV export writes (WP-9, FR-070). Orphans are left
   * out: their key, module or channel is gone, so a file could not bring them
   * back.
   */
  async exportRows(query: ExportTranslationsQuery): Promise<Array<{ row: TranslationRow; english: Forms }>> {
    return (await this.filtered(query, false)).map((entry) => ({ row: entry.row, english: entry.english ?? {} }));
  }

  /** The filtered rows, in list order; orphan rows last, when asked for. */
  private async filtered(
    query: ExportTranslationsQuery,
    withOrphans: boolean,
  ): Promise<Array<{ row: TranslationRow; english: Forms | null }>> {
    if (query.surface !== this.surface) return [];
    const languages = query.languages ?? [...this.deps.enabledLanguages()];
    const namespaces = query.namespace === undefined ? undefined : new Set(query.namespace);
    const channelId = query.scope === 'instance' ? null : query.scope;
    const loaded = await this.load(languages, {
      ...(namespaces?.size === 1 ? { namespace: [...namespaces][0]! } : {}),
      channel: channelId,
    });

    const keys = this.keysOf(loaded.snapshots, namespaces);
    const needle = query.q?.toLowerCase();
    const filter = query.filter;
    const rows: Array<{ row: TranslationRow; english: Forms | null }> = [];
    for (const key of keys) {
      const row = this.rowOf(key, languages, channelId, loaded);
      if (needle !== undefined && needle !== '' && !matches(row, needle)) continue;
      if (filter !== undefined && !this.passes(row, key, filter, channelId, loaded)) continue;
      rows.push({ row, english: defaultFormsOf(key, loaded.snapshots.get('en')?.bundles.get(key.namespace) ?? {}) });
    }
    // Orphans with no ordinary row (their key, module or channel is gone):
    // listed so they can be opened and deleted. Every channel's are listed at
    // the instance scope under `status:orphaned`.
    if (withOrphans && (filter === undefined || filter === 'overridden' || filter === 'status:orphaned')) {
      const everyChannel = channelId === null && filter === 'status:orphaned';
      for (const row of await this.orphanRows(languages, channelId, everyChannel, namespaces, loaded.snapshots)) {
        if (needle !== undefined && needle !== '' && !matches(row, needle)) continue;
        rows.push({ row, english: null });
      }
    }
    return rows;
  }

  /** One row, for the answer to a write; `null` when the key is not in the catalogue. */
  async row(
    namespace: string,
    key: string,
    scope: TranslationScope,
    languages: readonly string[] = this.deps.enabledLanguages(),
  ): Promise<TranslationRow | null> {
    const channelId = scope === 'instance' ? null : scope;
    const loaded = await this.load(languages, { namespace, key, channel: channelId });
    const found = this.find(loaded.snapshots, namespace, key);
    return found === null ? null : this.rowOf(found, languages, channelId, loaded);
  }

  /** One key with its references, required forms and layer chain per language. */
  async entry(query: TranslationEntryQuery): Promise<TranslationEntry | null> {
    if (query.surface !== this.surface) return null;
    const languages = [...this.deps.enabledLanguages()];
    const channelId = query.scope === 'instance' ? null : query.scope;
    const loaded = await this.load(languages, { namespace: query.namespace, key: query.key, channel: channelId });
    const key = this.find(loaded.snapshots, query.namespace, query.key);
    if (key === null) return this.orphanEntry(query, languages, channelId, loaded.snapshots);
    const row = this.rowOf(key, languages, channelId, loaded);

    const perLanguage: TranslationEntry['perLanguage'] = {};
    for (const language of languages) {
      const own = (channelId === null ? loaded.instance : loaded.channel).get(key.namespace)?.get(language)?.get(key.key);
      perLanguage[language] = {
        ...row.perLanguage[language]!,
        requiredCategories: key.shape === 'plural' ? requiredCategories(language) : ['other'],
        chain: this.chainOf(key, language, channelId, loaded),
        ...(own?.status === 'base_changed' ? { previousBase: (own.baseFormsAtSave as TranslationForms | null) ?? null } : {}),
      };
    }
    return { ...row, reference: this.referenceOf(key, loaded.snapshots), perLanguage };
  }

  /** Completeness and status counts per enabled language (FR-012, FR-043). */
  async summary(): Promise<{ languages: TranslationLanguageSummary[] }> {
    const counted = await this.summaryWithCounts();
    return { languages: counted.map(({ keyCount: _keyCount, translatedCount: _translatedCount, ...summary }) => summary) };
  }

  /** The summary with the counts its ratios came from, so two surfaces can be merged. */
  async summaryWithCounts(): Promise<CountedLanguageSummary[]> {
    const languages = [...this.deps.enabledLanguages()];
    const loaded = await this.load(languages, { channel: 'all' });
    const keys = this.keysOf(loaded.snapshots, undefined);
    const rows = await this.deps.readOverrides({ channel: 'all' });

    const summaries: CountedLanguageSummary[] = [];
    for (const language of languages) {
      const perModule = new Map<string, { translated: number; total: number }>();
      let translated = 0;
      for (const key of keys) {
        const counts = perModule.get(key.namespace) ?? { translated: 0, total: 0 };
        counts.total += 1;
        if (this.isTranslated(key, language, null, loaded)) {
          counts.translated += 1;
          translated += 1;
        }
        perModule.set(key.namespace, counts);
      }
      const overall = ratio(translated, keys.length);
      const statusCounts = Object.fromEntries(TRANSLATION_OVERRIDE_STATUSES.map((status) => [status, 0])) as Record<
        TranslationOverrideStatus,
        number
      >;
      for (const row of rows) {
        if (row.language === language && !this.isHidden(row.namespace, loaded.snapshots)) statusCounts[row.status] += 1;
      }
      summaries.push({
        language,
        completeness: {
          overall,
          bySurface: { [this.surface]: overall },
          byModule: Object.fromEntries([...perModule].map(([namespace, c]) => [namespace, ratio(c.translated, c.total)])),
        },
        statusCounts,
        keyCount: keys.length,
        translatedCount: translated,
      });
    }
    return summaries;
  }

  /**
   * The catalogue key `key` names, or `null`: an unknown key, a suffixed key
   * of a group, a module that is off.
   */
  async keyOf(namespace: string, key: string): Promise<CatalogueKey | null> {
    const snapshots = await this.snapshotsOf(['en']);
    return this.find(snapshots, namespace, key);
  }

  /**
   * The shipped defaults a write is validated against: English first, then
   * each other language that ships the key.
   */
  async referenceFor(key: CatalogueKey, language: string): Promise<Array<{ language: string; forms: Forms }>> {
    const snapshots = await this.snapshotsOf(languageChain(language));
    return this.referenceOf(key, snapshots);
  }

  /**
   * The text the shipped layers give `key` in `language` — overlay, then
   * default, then the same in English. What an instance override inherits;
   * what a channel override inherits when no applied instance override is
   * above it. `{ other }` for a message.
   */
  async shippedFormsOf(key: CatalogueKey, language: string): Promise<Forms | null> {
    const snapshots = await this.snapshotsOf(languageChain(language));
    const chain: LanguageLayers[] = languageChain(language).map((code) => ({
      language: code,
      overlay: snapshots.get(code)?.overlay.get(key.namespace),
      default: snapshots.get(code)?.bundles.get(key.namespace),
    }));
    return formsOf(key, chain)?.forms ?? null;
  }

  /** Whether `salesChannelId` holds an orphaned override: its scope stays readable after the channel is gone. */
  async hasOrphansIn(salesChannelId: string): Promise<boolean> {
    const rows = await this.deps.readOverrides({ channel: salesChannelId });
    return rows.some((row) => row.salesChannelId === salesChannelId && row.status === 'orphaned');
  }

  // -------------------------------------------------------------------------

  /**
   * A module that is installed but off: its keys and overrides are hidden and
   * kept (FR-062). A module that is not installed has no bundle at all; its
   * overrides are orphans, shown so that they can be deleted.
   */
  private isHidden(namespace: string, snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>): boolean {
    if (this.deps.isPresent(namespace)) return false;
    return snapshots.get('en')?.bundles.has(namespace) ?? false;
  }

  /**
   * The orphaned overrides no ordinary row shows, one row per key and scope:
   * the stored text only — no default, no effective text, nothing inherited.
   * With `everyChannel`, every scope's; otherwise the requested scope's.
   */
  private async orphanRows(
    languages: readonly string[],
    channelId: string | null,
    everyChannel: boolean,
    namespaces: ReadonlySet<string> | undefined,
    snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>,
  ): Promise<TranslationRow[]> {
    const stored = await this.deps.readOverrides({
      ...(namespaces?.size === 1 ? { namespace: [...namespaces][0]! } : {}),
      channel: everyChannel ? 'all' : channelId,
    });
    const shown = new Set(languages);
    const groups = new Map<string, CatalogueOverrideRow[]>();
    for (const row of stored) {
      if (row.status !== 'orphaned' || !shown.has(row.language)) continue;
      if (namespaces !== undefined && !namespaces.has(row.namespace)) continue;
      if (!everyChannel && row.salesChannelId !== channelId) continue;
      if (this.isHidden(row.namespace, snapshots)) continue;
      // Held at the requested scope under a key the catalogue has: the ordinary row shows it.
      if (row.salesChannelId === channelId && this.find(snapshots, row.namespace, row.key) !== null) continue;
      const id = `${row.namespace}\u0000${row.key}\u0000${row.salesChannelId ?? ''}`;
      const group = groups.get(id) ?? [];
      group.push(row);
      groups.set(id, group);
    }
    return [...groups.keys()].sort(compare).map((id) => orphanRowOf(this.surface, groups.get(id)!, languages, channelId));
  }

  /** The entry of an orphan whose key or module is gone, at its own scope; `null` when there is none. */
  private async orphanEntry(
    query: TranslationEntryQuery,
    languages: readonly string[],
    channelId: string | null,
    snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>,
  ): Promise<TranslationEntry | null> {
    if (this.isHidden(query.namespace, snapshots)) return null;
    const rows = (await this.deps.readOverrides({ namespace: query.namespace, key: query.key, channel: channelId })).filter(
      (row) => row.status === 'orphaned' && row.salesChannelId === channelId,
    );
    if (rows.length === 0) return null;
    const row = orphanRowOf(this.surface, rows, languages, channelId);
    const perLanguage: TranslationEntry['perLanguage'] = {};
    for (const language of languages) {
      perLanguage[language] = {
        ...row.perLanguage[language]!,
        requiredCategories: row.shape === 'plural' ? requiredCategories(language) : ['other'],
        chain: [],
      };
    }
    return { ...row, reference: [], perLanguage };
  }

  private async snapshotsOf(languages: readonly string[]): Promise<Map<string, CatalogueLanguageSnapshot>> {
    const codes = new Set(['en', ...languages]);
    const snapshots = new Map<string, CatalogueLanguageSnapshot>();
    for (const code of codes) snapshots.set(code, await this.deps.snapshot(code));
    return snapshots;
  }

  private async load(languages: readonly string[], filter: CatalogueOverrideFilter): Promise<Loaded> {
    const snapshots = await this.snapshotsOf([...languages, ...this.deps.enabledLanguages()]);
    const rows = await this.deps.readOverrides(filter);
    const instance: OverrideIndex = new Map();
    const channel: OverrideIndex = new Map();
    for (const row of rows) {
      if (row.salesChannelId === null) index(instance, row);
      else if (filter.channel !== null && filter.channel !== 'all' && row.salesChannelId === filter.channel) {
        index(channel, row);
      }
    }
    return { snapshots, instance, channel };
  }

  /** Every catalogue key of the present namespaces, sorted by namespace, then key. */
  private keysOf(
    snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>,
    namespaces: ReadonlySet<string> | undefined,
  ): CatalogueKey[] {
    const english = snapshots.get('en')?.bundles ?? new Map<string, TranslationBundleEntries>();
    const keys: CatalogueKey[] = [];
    for (const namespace of [...english.keys()].sort(compare)) {
      if (namespaces !== undefined && !namespaces.has(namespace)) continue;
      if (!this.deps.isPresent(namespace)) continue;
      const entries = english.get(namespace)!;
      const seen = new Map<string, TranslationShape>();
      for (const raw of Object.keys(entries)) {
        const split = splitPluralKey(raw);
        if (split !== null && isSourcePluralGroup(entries, split.base)) seen.set(split.base, 'plural');
        else if (!seen.has(raw)) seen.set(raw, 'message');
      }
      for (const key of [...seen.keys()].sort(compare)) keys.push({ namespace, key, shape: seen.get(key)! });
    }
    return keys;
  }

  private find(
    snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>,
    namespace: string,
    key: string,
  ): CatalogueKey | null {
    if (!this.deps.isPresent(namespace)) return null;
    const english = snapshots.get('en')?.bundles.get(namespace);
    if (english === undefined) return null;
    if (isSourcePluralGroup(english, key)) return { namespace, key, shape: 'plural' };
    if (!Object.hasOwn(english, key)) return null;
    const split = splitPluralKey(key);
    if (split !== null && isSourcePluralGroup(english, split.base)) return null;
    return { namespace, key, shape: 'message' };
  }

  private rowOf(
    key: CatalogueKey,
    languages: readonly string[],
    channelId: string | null,
    loaded: Loaded,
  ): TranslationRow {
    const english = loaded.snapshots.get('en')?.bundles.get(key.namespace) ?? {};
    const defaults = defaultFormsOf(key, english) ?? {};
    const perLanguage: TranslationRow['perLanguage'] = {};
    for (const language of languages) {
      const chain = this.layersOf(key.namespace, language, channelId, loaded);
      const resolved = formsOf(key, chain);
      const own = (channelId === null ? loaded.instance : loaded.channel).get(key.namespace)?.get(language)?.get(key.key);
      const beneath = formsOf(key, this.layersOf(key.namespace, language, channelId, loaded, true));
      const moduleId = beneath === null ? undefined : this.moduleIdOf(key, beneath.language, beneath.layer, loaded);
      perLanguage[language] = {
        effective: (resolved?.forms as TranslationForms | undefined) ?? null,
        inheritedFrom:
          beneath === null
            ? null
            : { layer: beneath.layer, language: beneath.language, ...(moduleId === undefined ? {} : { moduleId }) },
        ...(own === undefined
          ? {}
          : { override: { forms: own.forms as TranslationForms, status: own.status, revision: own.revision } }),
      };
    }
    const overlayModuleIds = this.overlayModuleIdsOf(key, loaded.snapshots);
    return {
      surface: this.surface,
      namespace: key.namespace,
      key: key.key,
      shape: key.shape,
      source: this.sourceOf(key, loaded.snapshots),
      ...(overlayModuleIds === undefined ? {} : { overlayModuleIds }),
      placeholders: placeholdersOf(defaults),
      tags: tagsOf(defaults['other']),
      perLanguage,
    };
  }

  /**
   * The layers of `language`'s chain at the scope. `withoutOwn` leaves out the
   * scope's own layer in `language` itself: what an override there sits over.
   */
  private layersOf(
    namespace: string,
    language: string,
    channelId: string | null,
    loaded: Loaded,
    withoutOwn = false,
  ): LanguageLayers[] {
    return languageChain(language).map((code) => {
      const snapshot = loaded.snapshots.get(code);
      const skip = withoutOwn && code === language;
      return {
        language: code,
        channel: channelId === null || skip ? undefined : layerOf(loaded.channel, namespace, code),
        instance: channelId === null && skip ? undefined : layerOf(loaded.instance, namespace, code),
        overlay: snapshot?.overlay.get(namespace),
        default: snapshot?.bundles.get(namespace),
      };
    });
  }

  /** Every layer holding (applied) text for the key, top down, ending in English. */
  private chainOf(
    key: CatalogueKey,
    language: string,
    channelId: string | null,
    loaded: Loaded,
  ): Array<{ layer: TranslationLayer; language: string; forms: TranslationForms; moduleId?: string }> {
    const steps: Array<{ layer: TranslationLayer; language: string; forms: TranslationForms; moduleId?: string }> = [];
    for (const layers of this.layersOf(key.namespace, language, channelId, loaded)) {
      for (const layer of LAYER_ORDER) {
        const forms = layerFormsOf(key, layers, layer);
        if (forms === null) continue;
        const moduleId = this.moduleIdOf(key, layers.language, layer, loaded);
        steps.push({
          layer,
          language: layers.language,
          forms: forms as TranslationForms,
          ...(moduleId === undefined ? {} : { moduleId }),
        });
      }
    }
    return steps;
  }

  /**
   * The overlay module that wrote the text, when the layer is `overlay` and
   * exactly one module wrote the key's forms in that language. Several writers
   * (a plural group split across overlays) leave it unset; the row's
   * `overlayModuleIds` still names them all.
   */
  private moduleIdOf(key: CatalogueKey, language: string, layer: TranslationLayer, loaded: Loaded): string | undefined {
    if (layer !== 'overlay') return undefined;
    const ids = writerIds(key, loaded.snapshots.get(language));
    return ids.length === 1 ? ids[0] : undefined;
  }

  /** Every overlay module that writes the key in a loaded language, sorted. */
  private overlayModuleIdsOf(
    key: CatalogueKey,
    snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>,
  ): string[] | undefined {
    const ids = new Set<string>();
    for (const snapshot of snapshots.values()) {
      for (const id of writerIds(key, snapshot)) ids.add(id);
    }
    if (ids.size === 0) return undefined;
    return [...ids].sort(compare);
  }

  private referenceOf(
    key: CatalogueKey,
    snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>,
  ): Array<{ language: string; forms: Forms }> {
    const reference: Array<{ language: string; forms: Forms }> = [];
    const codes = ['en', ...[...snapshots.keys()].filter((code) => code !== 'en')];
    for (const code of codes) {
      const bundle = snapshots.get(code)?.bundles.get(key.namespace);
      const forms = bundle === undefined ? null : defaultFormsOf(key, bundle);
      if (forms !== null) reference.push({ language: code, forms });
    }
    return reference;
  }

  private sourceOf(key: CatalogueKey, snapshots: ReadonlyMap<string, CatalogueLanguageSnapshot>): TranslationSource {
    for (const snapshot of snapshots.values()) {
      const overlay = snapshot.overlay.get(key.namespace);
      if (overlay !== undefined && defaultFormsOf(key, overlay) !== null) return 'overlay';
    }
    return 'module';
  }

  /**
   * Whether `language` has the key without falling back to English: a message
   * resolves, a plural group holds every form the language requires. The
   * instance overrides count; at a channel scope that channel's count too.
   */
  private isTranslated(key: CatalogueKey, language: string, channelId: string | null, loaded: Loaded): boolean {
    const own = this.layersOf(key.namespace, language, channelId, loaded).filter((layers) => layers.language === language);
    if (key.shape === 'message') return resolveTranslation(own, key.key) !== null;
    const unit = pluralUnitOf(own, key.key);
    return unit !== null && requiredCategories(language).every((category) => unit.forms[category] !== undefined);
  }

  private passes(
    row: TranslationRow,
    key: CatalogueKey,
    filter: string,
    channelId: string | null,
    loaded: Loaded,
  ): boolean {
    if (filter === 'overridden') return Object.values(row.perLanguage).some((cell) => cell.override !== undefined);
    const [kind, value] = filter.split(':') as [string, string];
    if (kind === 'missingIn') return !this.isTranslated(key, value, channelId, loaded);
    if (kind === 'status') return Object.values(row.perLanguage).some((cell) => cell.override?.status === value);
    if (kind === 'source') return row.source === value;
    return true;
  }
}

// ---------------------------------------------------------------------------

/** One orphan row: the stored overrides of one key at one scope, nothing else. */
function orphanRowOf(
  surface: TranslationSurface,
  group: readonly CatalogueOverrideRow[],
  languages: readonly string[],
  channelId: string | null,
): TranslationRow {
  const first = group[0]!;
  const perLanguage: TranslationRow['perLanguage'] = {};
  for (const language of languages) {
    const own = group.find((row) => row.language === language);
    perLanguage[language] = {
      effective: null,
      inheritedFrom: null,
      ...(own === undefined
        ? {}
        : {
            override: {
              forms: own.forms as TranslationForms,
              status: own.status,
              revision: own.revision,
              ...(own.salesChannelId === channelId ? {} : { salesChannelId: own.salesChannelId }),
            },
          }),
    };
  }
  return {
    surface,
    namespace: first.namespace,
    key: first.key,
    shape: first.shape,
    source: 'module',
    placeholders: [],
    tags: [],
    perLanguage,
  };
}

function matchesOverride(row: TranslationRow, needle: string): boolean {
  return Object.values(row.perLanguage).some((cell) =>
    Object.values(cell.override?.forms ?? {}).some((text) => text !== undefined && text.toLowerCase().includes(needle)),
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ratio(part: number, whole: number): number {
  return whole === 0 ? 1 : part / whole;
}

function index(target: OverrideIndex, row: CatalogueOverrideRow): void {
  const byLanguage = target.get(row.namespace) ?? new Map<string, Map<string, CatalogueOverrideRow>>();
  const byKey = byLanguage.get(row.language) ?? new Map<string, CatalogueOverrideRow>();
  byKey.set(row.key, row);
  byLanguage.set(row.language, byKey);
  target.set(row.namespace, byLanguage);
}

function layerOf(source: OverrideIndex, namespace: string, language: string): OverrideLayer | undefined {
  const rows = source.get(namespace)?.get(language);
  if (rows === undefined) return undefined;
  const layer = new Map<string, StoredOverride>();
  for (const [key, row] of rows) layer.set(key, { shape: row.shape, forms: row.forms, status: row.status });
  return layer;
}

/**
 * Overlay modules that wrote `key` in this language's overlay file. A plural
 * group is one row: every suffixed form that the file sets contributes its
 * writer. A group without `.other` is not the catalogue's row.
 */
function writerIds(key: CatalogueKey, snapshot: CatalogueLanguageSnapshot | undefined): string[] {
  if (snapshot === undefined) return [];
  const entries = snapshot.overlay.get(key.namespace);
  const owners = snapshot.overlayOwners?.get(key.namespace);
  if (entries === undefined || owners === undefined) return [];
  if (key.shape === 'plural' && !Object.hasOwn(entries, `${key.key}.other`)) return [];
  const ids: string[] = [];
  const add = (storageKey: string): void => {
    if (!Object.hasOwn(entries, storageKey)) return;
    const id = owners[storageKey];
    if (id === undefined || ids.includes(id)) return;
    ids.push(id);
  };
  if (key.shape === 'message') add(key.key);
  else for (const category of PLURAL_CATEGORIES) add(`${key.key}.${category}`);
  return ids;
}

/** A flat layer's text for the key: `{ other }` for a message, the group's forms for a plural. */
function defaultFormsOf(key: CatalogueKey, entries: TranslationBundleEntries): Forms | null {
  if (key.shape === 'message') {
    return Object.hasOwn(entries, key.key) ? { other: entries[key.key]! } : null;
  }
  if (!Object.hasOwn(entries, `${key.key}.other`)) return null;
  const forms: Record<string, string> = {};
  for (const category of PLURAL_CATEGORIES) {
    const text = entries[`${key.key}.${category}`];
    if (text !== undefined) forms[category] = text;
  }
  return forms;
}

function layerFormsOf(
  key: CatalogueKey,
  layers: LanguageLayers,
  layer: 'channel' | 'instance' | 'overlay' | 'default',
): Forms | null {
  if (layer === 'channel' || layer === 'instance') {
    const stored = layers[layer]?.get(key.key);
    if (stored === undefined || !isOverrideApplied(stored.status) || stored.shape !== key.shape) return null;
    return stored.forms;
  }
  const entries = layers[layer];
  return entries === undefined ? null : defaultFormsOf(key, entries);
}

/** The text the chain resolves the key to, with the layer and language it came from. */
function formsOf(
  key: CatalogueKey,
  chain: readonly LanguageLayers[],
): { forms: Forms; layer: TranslationLayer; language: string } | null {
  if (key.shape === 'plural') {
    const unit = pluralUnitOf(chain, key.key);
    return unit === null ? null : { forms: unit.forms as Forms, layer: unit.layer, language: unit.language };
  }
  const resolved = resolveTranslation(chain, key.key);
  return resolved === null ? null : { forms: { other: resolved.text }, layer: resolved.layer, language: resolved.language };
}

/** The placeholders the English default offers, over every form, sorted. */
function placeholdersOf(forms: Forms): string[] {
  const names = new Set<string>();
  for (const text of Object.values(forms)) {
    const parsed = parseMessage(text);
    if (parsed.ok) for (const name of parsed.message.placeholders) names.add(name);
  }
  return [...names].sort(compare);
}

/** The English default's tag multiset, one entry per occurrence, sorted. */
function tagsOf(text: string | undefined): string[] {
  if (text === undefined) return [];
  const parsed = parseMessage(text);
  if (!parsed.ok) return [];
  const tags: string[] = [];
  for (const [tag, count] of parsed.message.tags) for (let i = 0; i < count; i += 1) tags.push(tag);
  return tags.sort(compare);
}

function matches(row: TranslationRow, needle: string): boolean {
  if (row.key.toLowerCase().includes(needle)) return true;
  if (matchesOverride(row, needle)) return true;
  for (const cell of Object.values(row.perLanguage)) {
    for (const text of Object.values(cell.effective ?? {})) {
      if (text !== undefined && text.toLowerCase().includes(needle)) return true;
    }
  }
  return false;
}
