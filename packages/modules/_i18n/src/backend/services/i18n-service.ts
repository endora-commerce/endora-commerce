import type { EntityManager } from '@mikro-orm/postgresql';
import {
  LANGUAGE_FALLBACK,
  SUPPORTED_LANGUAGES,
  type I18nCoverageLanguage,
  type I18nCoverageModule,
  type I18nCoverageResponse,
  formatPlain,
  parseMessage,
  type MessageNodes,
  type SupportedAdminLanguage,
  type TranslationBundleEntries,
  type TranslateOptions,
  type TranslationLanguageEntry,
} from '@endora-commerce/contracts';
import { currentRequestMeta, currentSalesChannel } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { TranslationBundle } from '../entities/translation-bundle.entity.js';
import { loadModuleBundles } from './bundle-loader.js';
import { translationChannelFor, type AmbientTranslationReader } from './channel-delta.js';
import { MissingKeyLogger } from './missing-key-logger.js';
import { TranslationSnapshotStore, type TranslationSnapshot } from './translation-snapshot.js';
import type { TranslationLanguages } from './translation-languages.js';
import {
  isOverrideApplied,
  languageChain,
  resolvePluralTranslation,
  resolveTranslation,
  type LanguageLayers,
  type OverrideLayer,
  type ResolvedTranslation,
} from './translation-resolver.js';

/**
 * Admin UI i18n resolver and bundle store — feature 019 /
 * data-model.md §8, research §R7 / R9.
 *
 * Public surface (every method is exercised by a test in
 * specs/019-admin-i18n/research.md §R12):
 *
 *   - `installBundlesForModule(moduleId, modulePath, bundlesDir)` —
 *      called by the lifecycle install hook for any module that declares
 *      `manifest.i18n`. UPSERTs one row per language into
 *      `translation_bundles`; the row's `version` defaults via the
 *      `translation_bundles_version_seq` sequence.
 *   - `removeBundlesForModule(moduleId)` — hard-uninstall path. DELETEs
 *      every row owned by the module. Soft-uninstall is a no-op
 *      (data-model §3).
 *   - `getMergedBundleForLanguage(language)` — returns the merged
 *      `{ moduleId: entries }` object served to the admin SPA at boot,
 *      together with the `version` vector consumed by the SPA's cache.
 *   - `translate(moduleId, key, language, params?)` — backend-side lookup
 *      with the (requested → en → placeholder) fallback chain.
 */

export interface I18nServiceDeps {
  em: () => EntityManager;
  missingKeyLogger?: MissingKeyLogger;
  /**
   * The instance snapshot of a language (layers 1, 3, 4) — spec 206. A
   * composition passes its {@link TranslationSnapshotStore}; a caller that
   * constructs the service over an `EntityManager` of its own (the CLI, the
   * lifecycle hooks, the acceptance probe) gets a store of its own, which has
   * no subscriber and so re-reads after the degraded-mode TTL.
   */
  snapshot?: Pick<TranslationSnapshotStore, 'get'>;
  /** Layer 5 for one `(language, channel)`; a `null` channel reads nothing. */
  channelDeltas?: { get(language: string, salesChannelId: string | null): Promise<ReadonlyMap<string, OverrideLayer>> };
  /** What the request scope says about the current reader, or `null` outside a request. */
  ambientReader?: () => AmbientTranslationReader | null;
  /** The enabled translation languages, for the admin language list. */
  translationLanguages?: Pick<TranslationLanguages, 'list'>;
}

/** Options of a backend-side lookup — the contracts' (`AdminI18nTranslatePort`). */
export type { TranslateOptions };

/**
 * One row of the admin language picker — the contracts'
 * `TranslationLanguageEntry`; `completeness` is the share of the English keys
 * the language answers at any layer, in [0, 1].
 */
export type TranslationLanguageListing = TranslationLanguageEntry;

export interface MergedBundle {
  /** `max(version)` of the language's bundle rows. */
  readonly version: number;
  /** The override revision the snapshot was read under. */
  readonly overrideRevision: number;
  readonly bundles: Record<string, TranslationBundleEntries>;
}

export class I18nService {
  private readonly em: () => EntityManager;
  private readonly missingKeyLogger: MissingKeyLogger;
  private readonly ownStore: TranslationSnapshotStore | null;
  private readonly snapshot: Pick<TranslationSnapshotStore, 'get'>;
  private readonly channelDeltas: NonNullable<I18nServiceDeps['channelDeltas']>;
  private readonly ambientReader: () => AmbientTranslationReader | null;
  private readonly translationLanguages: Pick<TranslationLanguages, 'list'> | null;
  /** The merged admin payload of a snapshot, built once per snapshot. */
  private readonly merged = new WeakMap<TranslationSnapshot, MergedBundle>();

  constructor(deps: I18nServiceDeps) {
    this.em = deps.em;
    this.missingKeyLogger = deps.missingKeyLogger ?? new MissingKeyLogger();
    this.ownStore = deps.snapshot ? null : new TranslationSnapshotStore({ em: deps.em });
    this.snapshot = deps.snapshot ?? this.ownStore!;
    this.channelDeltas = deps.channelDeltas ?? {
      get: (language, salesChannelId) =>
        this.ownStore ? this.ownStore.getChannelDelta(language, salesChannelId) : Promise.resolve(new Map()),
    };
    this.ambientReader = deps.ambientReader ?? ambientTranslationReader;
    this.translationLanguages = deps.translationLanguages ?? null;
  }

  // -------------------------------------------------------------------------
  // Lifecycle hook surface — driven by feature 018's orchestrator.
  // -------------------------------------------------------------------------

  /**
   * Install (or update) every supported-language bundle for one module
   * by reading the JSON files at `<modulePath>/<bundlesDir>/<lang>.json`.
   * The loader rejects malformed input via `BundleLoadError`; the
   * lifecycle orchestrator surfaces that error as the install failure.
   *
   * `changed` names the languages whose **stored** entries differ from the
   * file, compared as `jsonb`, so key order is not a change. A language with
   * no row before this call is not in it: a first install has no override
   * written against the module's texts to move or re-classify. It is what
   * lets `module:install` say when `i18n:reload` has work to do (issue
   * #2483); the `version` still advances on every pass, changed or not.
   */
  async installBundlesForModule(
    moduleId: string,
    modulePath: string,
    bundlesDir: string,
    em?: EntityManager,
  ): Promise<{ installed: SupportedAdminLanguage[]; changed: SupportedAdminLanguage[] }> {
    const loaded = loadModuleBundles(moduleId, modulePath, bundlesDir);
    const targetEm = em ?? this.em();
    const installed: SupportedAdminLanguage[] = [];
    const changed: SupportedAdminLanguage[] = [];
    for (const [language, entries] of loaded.byLanguage) {
      // Single-statement UPSERT — INSERT bumps `version` via the column
      // default (nextval); the conflict UPDATE bumps it explicitly so
      // every successful install advances the sequence regardless of
      // whether the row existed (research §R9).
      //
      // Through `targetEm.execute`, not `targetEm.getKnex().raw`: the knex
      // instance is connection-level and carries no transaction context, so a
      // caller that passes a transactional `em` — as the signature invites, and
      // as the install path's revert semantics assume — got rows that outlived
      // its rollback (issue #200).
      //
      // The `previous` CTE reads the row as it was before this statement — every
      // part of one statement sees the same snapshot — so `changed` compares the
      // stored entries with the file without a second round-trip, and is false
      // for a row this statement inserts.
      const [row] = await targetEm.execute<Array<{ changed: boolean }>>(
        `with "previous" as (select "entries" from "translation_bundles" ` +
          `where "module_id" = ? and "language_code" = ?) ` +
          `insert into "translation_bundles" ("module_id", "language_code", "entries", "installed_at", "updated_at") ` +
          `values (?, ?, ?::jsonb, now(), now()) ` +
          `on conflict ("module_id", "language_code") do update set ` +
          `"entries" = excluded."entries", ` +
          `"version" = nextval('translation_bundles_version_seq'), ` +
          `"updated_at" = now() ` +
          `returning exists (select 1 from "previous") ` +
          `and "entries" is distinct from (select "entries" from "previous") as "changed"`,
        [moduleId, language, moduleId, language, JSON.stringify(entries)],
      );
      installed.push(language);
      if (row?.changed === true) changed.push(language);
    }
    // Force the next read for any affected language to rebuild from DB.
    for (const language of installed) {
      this.ownStore?.invalidate(language);
    }
    return { installed, changed };
  }

  /** Hard-uninstall — soft-uninstall is a no-op (data-model §3). */
  async removeBundlesForModule(
    moduleId: string,
    em?: EntityManager,
  ): Promise<{ removed: number }> {
    // command-coverage-ignore: idempotent lifecycle reconciler/seed — a system-
    // invariant repair, not an operator-initiated audited write.
    const targetEm = em ?? this.em();
    const removed = await targetEm.nativeDelete(TranslationBundle, { moduleId });
    // Affected languages are unknown without a SELECT-then-DELETE; clear all.
    this.ownStore?.invalidate();
    // Feature 021: drop accumulator entries so the diagnostic stops reporting
    // the now-uninstalled module.
    this.missingKeyLogger.pruneModule(moduleId);
    return { removed };
  }

  // -------------------------------------------------------------------------
  // Coverage diagnostic — feature 021.
  // -------------------------------------------------------------------------

  /**
   * Build a `(moduleId, languageCode)` coverage snapshot combining:
   *   - the `MissingKeyLogger` accumulator (runtime fallback events), and
   *   - a static comparison of the shipped bundle entries per language.
   *
   * Modules and languages can be filtered before serialisation. `includeKeys`
   * defaults to `'missing'`; set `'all'` to return every key the runtime has
   * seen (large; intended for deep inspection).
   */
  async getCoverageSnapshot(
    filter: {
      moduleIds?: string[];
      /** Translation languages (spec 206); every enabled one when absent. */
      languageCodes?: string[];
      includeKeys?: 'missing' | 'all';
    } = {},
    em?: EntityManager,
  ): Promise<I18nCoverageResponse> {
    const targetEm = em ?? this.em();
    const moduleFilter = filter.moduleIds && filter.moduleIds.length > 0
      ? new Set(filter.moduleIds)
      : null;
    const langFilter = filter.languageCodes && filter.languageCodes.length > 0
      ? new Set(filter.languageCodes)
      : null;

    // Load every bundle from the DB. The bundles table is small (one row per
    // module-language pair); a full scan is fine for a diagnostic that runs
    // at admin-review cadence.
    const rows = await targetEm.find(TranslationBundle, {});
    const byModule = new Map<string, Map<string, TranslationBundleEntries>>();
    for (const row of rows) {
      const exposedId = exposedBundleNamespace(row.moduleId);
      if (moduleFilter && !moduleFilter.has(exposedId)) continue;
      const langs = byModule.get(exposedId) ?? new Map();
      langs.set(row.languageCode, row.entries);
      byModule.set(exposedId, langs);
    }

    // Index the accumulator by (moduleId, languageCode) → Set<key>.
    const runtimeMissing = new Map<string, Map<string, Set<string>>>();
    const runtimeFellBackToEn = new Map<string, Map<string, Set<string>>>();
    for (const entry of this.missingKeyLogger.snapshot()) {
      if (moduleFilter && !moduleFilter.has(entry.moduleId)) continue;
      const lang = entry.languageCode;
      if (langFilter && !langFilter.has(lang)) continue;
      const missingMap = runtimeMissing.get(entry.moduleId) ?? new Map();
      const missingSet = missingMap.get(lang) ?? new Set<string>();
      missingSet.add(entry.key);
      missingMap.set(lang, missingSet);
      runtimeMissing.set(entry.moduleId, missingMap);
      if (entry.fellBackTo === 'en') {
        const fbMap = runtimeFellBackToEn.get(entry.moduleId) ?? new Map();
        const fbSet = fbMap.get(lang) ?? new Set<string>();
        fbSet.add(entry.key);
        fbMap.set(lang, fbSet);
        runtimeFellBackToEn.set(entry.moduleId, fbMap);
      }
    }

    // Spec 206 — every enabled translation language, English first; without
    // the language set (a bare service), English and Polish as before.
    const coverageLanguages: readonly string[] = this.translationLanguages
      ? this.translationLanguages.list().map((language) => language.code)
      : SUPPORTED_LANGUAGES;

    const allModuleIds = new Set<string>([
      ...byModule.keys(),
      ...runtimeMissing.keys(),
    ]);

    const modules: I18nCoverageModule[] = [];
    for (const moduleId of Array.from(allModuleIds).sort()) {
      const langs = byModule.get(moduleId) ?? new Map();
      const languages: I18nCoverageLanguage[] = [];
      for (const lang of coverageLanguages) {
        if (langFilter && !langFilter.has(lang)) continue;
        const entries = langs.get(lang) ?? {};
        const otherEntries = lang === LANGUAGE_FALLBACK
          ? (Array.from(langs.entries()).find(([k]) => k !== LANGUAGE_FALLBACK)?.[1] ?? {})
          : (langs.get(LANGUAGE_FALLBACK) ?? {});
        // Static-scan missing: keys present in any other language but absent
        // in this one.
        const staticMissing = new Set<string>();
        for (const k of Object.keys(otherEntries)) {
          if (!(k in entries)) staticMissing.add(k);
        }
        // Union with the runtime accumulator's missing set.
        const runtimeSet = runtimeMissing.get(moduleId)?.get(lang) ?? new Set();
        for (const k of runtimeSet) staticMissing.add(k);
        const missingKeys = Array.from(staticMissing).sort();
        const fbSet = runtimeFellBackToEn.get(moduleId)?.get(lang) ?? new Set();
        languages.push({
          languageCode: lang,
          totalKeysSeen: Object.keys(entries).length + (filter.includeKeys === 'all' ? 0 : 0),
          missingCount: missingKeys.length,
          missingKeys,
          fellBackToEnCount: fbSet.size,
          fellBackToEnKeys: Array.from(fbSet).sort(),
        });
      }
      modules.push({ moduleId, languages });
    }

    return {
      capturedAt: new Date().toISOString(),
      modules,
    };
  }

  // -------------------------------------------------------------------------
  // Read surface — driven by the GET /api/v1/admin/i18n/bundles endpoint.
  // -------------------------------------------------------------------------

  /**
   * The merged admin payload of one language: per namespace, the owner bundle
   * with the overlay override files and the instance overrides laid over it
   * (plural overrides expanded to their suffixed keys). Instance scope: the
   * admin is never channel-scoped (research R16). Built once per snapshot;
   * no query while the snapshot is warm.
   *
   * `_em` is accepted for the callers written against the version probe this
   * replaced; the snapshot store reads through its own `EntityManager`.
   */
  async getMergedBundleForLanguage(language: string, _em?: EntityManager): Promise<MergedBundle> {
    const snapshot = await this.snapshot.get(language);
    const cached = this.merged.get(snapshot);
    if (cached) return cached;
    const bundles: Record<string, TranslationBundleEntries> = {};
    const namespaces = new Set<string>([
      ...snapshot.bundles.keys(),
      ...snapshot.overlay.keys(),
      ...snapshot.instance.keys(),
    ]);
    for (const namespace of namespaces) {
      // The `_i18n` module ships its own bundle as the synthetic `core`
      // namespace that owns admin-chrome strings (AppShell, login,
      // profile). Stored rows stay keyed by `_i18n` so they line up with
      // `module_registrations`; the rename happens at the resolver
      // boundary so consumers (Admin SPA + backend `translate(...)`
      // calls) look it up under `core`. See data-model.md §3 / §4 and
      // research.md §R7.
      const entries: Record<string, string> = {
        ...(snapshot.bundles.get(namespace) ?? {}),
        ...(snapshot.overlay.get(namespace) ?? {}),
      };
      for (const [key, override] of snapshot.instance.get(namespace) ?? []) {
        if (!isOverrideApplied(override.status)) continue;
        if (override.shape === 'plural') {
          for (const [category, text] of Object.entries(override.forms)) entries[`${key}.${category}`] = text;
        } else if (override.forms.other !== undefined) {
          entries[key] = override.forms.other;
        }
      }
      bundles[exposedBundleNamespace(namespace)] = entries;
    }
    const result: MergedBundle = {
      version: snapshot.bundleVersion,
      overrideRevision: snapshot.overrideRevision,
      bundles,
    };
    this.merged.set(snapshot, result);
    return result;
  }

  /**
   * The admin language picker: every enabled translation language, whether a
   * module ships it, and how much of the English key set it answers.
   */
  async listTranslationLanguages(): Promise<TranslationLanguageListing[]> {
    const languages = this.translationLanguages?.list() ?? [
      { code: 'en', nativeLabel: 'English' },
      { code: 'pl', nativeLabel: 'Polski' },
    ];
    const english = await this.snapshot.get(LANGUAGE_FALLBACK);
    let total = 0;
    for (const entries of english.bundles.values()) total += Object.keys(entries).length;
    const listing: TranslationLanguageListing[] = [];
    for (const { code, nativeLabel } of languages) {
      const snapshot = code === LANGUAGE_FALLBACK ? english : await this.snapshot.get(code);
      let covered = 0;
      for (const [namespace, englishEntries] of english.bundles) {
        const layers: LanguageLayers = {
          language: code,
          instance: snapshot.instance.get(namespace),
          overlay: snapshot.overlay.get(namespace),
          default: snapshot.bundles.get(namespace),
        };
        for (const key of Object.keys(englishEntries)) {
          if (resolveTranslation([layers], key) !== null) covered += 1;
        }
      }
      listing.push({
        code,
        nativeLabel,
        shipped: snapshot.bundles.size > 0,
        completeness: total === 0 ? 1 : Math.min(1, covered / total),
      });
    }
    return listing;
  }

  // -------------------------------------------------------------------------
  // Resolver — backend-side string lookup for emitted messages
  // (audit-log labels, validation messages, notifications, etc.).
  // -------------------------------------------------------------------------

  /**
   * The effective text of `moduleId.key` for the reader: channel override →
   * instance override → overlay file → owner bundle, in the reader's language
   * and then in English (spec 206, research R3); the `moduleId.key`
   * placeholder when no layer of either has it. No query once the snapshots
   * and the reader's channel delta are warm (FR-051).
   */
  async translate(
    moduleId: string,
    key: string,
    language: string,
    params?: Record<string, string | number>,
    options?: TranslateOptions,
  ): Promise<string> {
    // The alias, applied on the **read** side — feature 090, Phase 3
    // (`specs/090-module-owned-error-codes/core-block-home.md` §4(c)).
    //
    // This module's bundle is exposed to clients under the synthetic namespace
    // `core`, for the reason `getMergedBundleForLanguage` gives above: the
    // admin SPA has called it that since feature 019 and does so in 132 places.
    // Every caller therefore asked for `core` — until this module declared the
    // platform's 100 error codes in its own manifest, which made the composed
    // routing map answer `_i18n` and `translate('_i18n', 'errors.INTERNAL', …)`
    // return the placeholder. Both composition roots turn a placeholder back
    // into the raiser's untranslated English, silently, so the symptom would
    // have been 41 codes losing their sentences in both shipped languages with
    // no log and no failing check. `backend/test/integration/_i18n/
    // platform-error-sentences.test.ts` is the assertion that refuses it.
    //
    // The snapshot is keyed by the **stored** id, so a caller asking for the
    // client alias `core` is looked up under `_i18n`; the logger and the merged
    // map speak the exposed id.
    //
    // **A module with no legacy namespace needs nothing equivalent.** This is
    // one fact about one repository's history, not a pattern to copy: a
    // stranger's module is looked up under the id it registers.
    const namespace = storedBundleNamespace(moduleId);
    const chain = await this.layersFor(namespace, language, options);
    const resolved = resolveTranslation(chain, key);
    if (options?.englishFallback === false && resolved?.language !== language) return `${moduleId}.${key}`;
    return this.answer(moduleId, key, language, resolved, params);
  }

  /**
   * A plural group resolved as one unit (FR-015): the form for `count` under
   * the plural rules of the language that answered, with `{count}` filled in.
   * The placeholder is the base key's.
   */
  async translatePlural(
    moduleId: string,
    baseKey: string,
    count: number,
    language: string,
    params?: Record<string, string | number>,
    options?: TranslateOptions,
  ): Promise<string> {
    const namespace = storedBundleNamespace(moduleId);
    const chain = await this.layersFor(namespace, language, options);
    const resolved = resolvePluralTranslation(chain, baseKey, count);
    return this.answer(moduleId, baseKey, language, resolved, { count, ...params });
  }

  private async layersFor(
    namespace: string,
    language: string,
    options: TranslateOptions | undefined,
  ): Promise<LanguageLayers[]> {
    const channel = translationChannelFor(options?.channel, options?.channel === undefined ? this.ambientReader() : null);
    const chain: LanguageLayers[] = [];
    for (const code of languageChain(language)) {
      const snapshot = await this.snapshot.get(code);
      const delta = channel === null ? undefined : await this.channelDeltas.get(code, channel);
      chain.push({
        language: code,
        ...(delta ? { channel: delta.get(namespace) ?? new Map() } : {}),
        instance: snapshot.instance.get(namespace),
        overlay: snapshot.overlay.get(namespace),
        default: snapshot.bundles.get(namespace),
      });
    }
    return chain;
  }

  /**
   * Rich text (spec 206, message-format contract § 6): the effective text of
   * `moduleId.key` parsed into nodes for a renderer that writes `<strong>`,
   * `<em>` and links itself. Values are the renderer's to insert. A miss is
   * one text node holding the placeholder; a text that does not parse is one
   * text node holding it as written.
   */
  async translateRich(
    moduleId: string,
    key: string,
    language: string,
    options?: TranslateOptions,
  ): Promise<MessageNodes> {
    const namespace = storedBundleNamespace(moduleId);
    const chain = await this.layersFor(namespace, language, options);
    const text = this.resolvedText(moduleId, key, language, resolveTranslation(chain, key));
    const parsed = parseMessage(text);
    return parsed.ok ? parsed.message.nodes : [{ kind: 'text', text }];
  }

  private answer(
    moduleId: string,
    key: string,
    language: string,
    resolved: ResolvedTranslation | null,
    params: Record<string, string | number> | undefined,
  ): string {
    if (resolved === null) return this.resolvedText(moduleId, key, language, null);
    // The contracts' plain renderer: placeholders filled, tags dropped with
    // their text kept; a text that does not parse degrades to placeholder
    // substitution over the raw text, as the helper this replaced did.
    return formatPlain(this.resolvedText(moduleId, key, language, resolved), params);
  }

  /** The text that answers, or the caller's placeholder — with the fallback logged. */
  private resolvedText(
    moduleId: string,
    key: string,
    language: string,
    resolved: ResolvedTranslation | null,
  ): string {
    // The **exposed** id, not the caller's: `getCoverageSnapshot` keys its
    // bundle side by the exposed id too, so logging `_i18n` here would report
    // a second module with no bundle and 0% coverage beside `core`.
    const bundleId = exposedBundleNamespace(moduleId);
    if (resolved !== null) {
      if (resolved.language !== language) {
        this.missingKeyLogger.logFallback({ moduleId: bundleId, languageCode: language, key, fellBackTo: 'en' });
      }
      return resolved.text;
    }
    this.missingKeyLogger.logFallback({ moduleId: bundleId, languageCode: language, key, fellBackTo: 'placeholder' });
    // The **caller's** id, and this one may not be normalised: both composition
    // roots recognise a miss by comparing the answer to `${moduleId}.${key}`
    // with the id they passed in, and answer the raiser's own message when it
    // matches. Returning `core.errors.INTERNAL` to a caller that asked about
    // `_i18n` would defeat that comparison and put the placeholder itself in
    // front of a client.
    return `${moduleId}.${key}`;
  }
}

/**
 * The reader as the request scope knows it (research R16): the path, the
 * actor kind and the resolved channel. `null` outside a request — a worker, a
 * CLI, a boot hook — which words a reply at instance scope.
 */
export function ambientTranslationReader(): AmbientTranslationReader | null {
  const meta = currentRequestMeta();
  if (!meta) return null;
  return {
    path: meta.path ?? null,
    actorKind: getTenantContext()?.actor.kind ?? 'anonymous',
    channelId: currentSalesChannel()?.id ?? null,
  };
}

// `SUPPORTED_LANGUAGES` and `BundleLoadError` were re-exported here "for tests /
// consumers", and the line went with T040b's packaging. Neither had a consumer:
// `SUPPORTED_LANGUAGES` is `@endora-commerce/contracts`', which every caller
// already imports from there, and `BundleLoadError` is published by this
// package's own `./backend` barrel beside `loadModuleBundles`. What made the
// line a defect rather than dead weight is that it is a bare `export { … }`
// over two *imported* bindings, so `readBackendSurface` — which follows the
// barrel's re-exports to decide whether a package publishes an entity class by
// name (D-168) — reached a specifier it cannot resolve and reported
// `unresolvable-reexport`. That verdict is right: a re-export it cannot read is
// the one case where a silent pass would mean "not looking".

/** Manifest id of the platform-internal i18n module (= the chrome bundle owner). */
const I18N_CHROME_MODULE_ID = '_i18n';
/** Synthetic namespace exposed to clients for the `_i18n` module's bundle. */
const CORE_NAMESPACE = 'core';

/**
 * `_i18n` -> `core`, written once — and this is now the **only** statement of it
 * in the tree (D-185, feature 090 Phase 4).
 *
 * It was eight applications over four files from four independently declared
 * constants. Six of them read the prefix chain — three in
 * `backend/scripts/check-error-translations.ts` and three in two of its tests —
 * and went with it when Phase 4 deleted the chain; the two here had already been
 * collapsed into this one function by the platform-block migration. Reaching one
 * copy was therefore done by deleting, never by rewriting.
 *
 * **A module with a legacy client-facing namespace is what needs this, and there
 * is exactly one.** `_i18n`'s bundle has answered to `core` since feature 019
 * and the admin SPA calls it that at 132 sites in 81 files, so the module id the
 * routing map carries and the namespace a client asks for are two different
 * words for one bundle. **A module written today has no such history and needs
 * nothing equivalent** — its id *is* its namespace, and copying this function
 * into another module would invent a second name for a bundle that has one.
 *
 * It is deliberately on the **read** side. The merged bundle map is the payload
 * `GET /api/v1/admin/i18n/bundles` serves, so aliasing it would change the wire
 * shape and duplicate the largest bundle for every admin boot; and the
 * placeholder `translate` returns is not aliased either, because both
 * composition roots recognise a miss by comparing that placeholder to the id
 * they passed in.
 *
 * Without it, 41 codes lose their sentences in **both** shipped languages,
 * silently: `translate('_i18n', …)` would return the raw key and the roots would
 * map a placeholder-equal result back to the raiser's untranslated English, with
 * no log and no finding.
 * `backend/test/integration/_i18n/platform-error-sentences.test.ts` is the
 * assertion, and it is a Polish one on purpose — the degradation is English.
 */
function exposedBundleNamespace(moduleId: string): string {
  return moduleId === I18N_CHROME_MODULE_ID ? CORE_NAMESPACE : moduleId;
}

/** The reverse of {@link exposedBundleNamespace}: the id a snapshot is keyed by. */
function storedBundleNamespace(moduleId: string): string {
  return moduleId === CORE_NAMESPACE ? I18N_CHROME_MODULE_ID : moduleId;
}
