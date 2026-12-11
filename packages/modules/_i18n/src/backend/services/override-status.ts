import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  PLURAL_CATEGORIES,
  isSourcePluralGroup,
  parseMessage,
  splitPluralKey,
  tagMultisetsEqual,
  type TranslationBundleEntries,
  type TranslationOverrideStatus,
  type TranslationShape,
  type TranslationSurface,
} from '@endora-commerce/contracts';
import {
  isOverrideApplied,
  languageChain,
  pluralUnitOf,
  resolveTranslation,
  type LanguageLayers,
} from './translation-resolver.js';

/**
 * Spec 206 (FR-040, FR-041, FR-042, research R6) — the stale-override report.
 *
 * Each override row records `base_hash`: the sha256 of the text it inherited
 * at its scope when it was saved. After anything that can move that text the
 * status is re-derived:
 *
 *   current       the base hash still matches                      applied
 *   base_changed  the inherited text moved, still compatible        applied, "needs review"
 *   incompatible  a placeholder/tag the new default does not offer, not applied
 *                 or message ↔ plural changed
 *   orphaned      the key is gone, or the override's sales channel  not applied, kept
 *                 no longer exists
 */

type FormsOrText = string | Readonly<Record<string, string>>;

export interface StatusSubject {
  readonly override: {
    readonly shape: TranslationShape;
    readonly forms: Readonly<Record<string, string>>;
    readonly baseHash: string;
    readonly salesChannelId: string | null;
  };
  /** The key's reference — its shipped defaults per language — or `null` when the key is gone. */
  readonly key: {
    readonly shape: TranslationShape;
    readonly defaults: Readonly<Record<string, FormsOrText>>;
  } | null;
  /** What the override inherits at its scope today. */
  readonly inherited: FormsOrText | null;
  /** Read only for a channel override. */
  readonly channelExists: boolean;
}

/** sha256 hex of a message text, or of the canonical JSON of a plural group (forms sorted by category). */
export function baseHashOf(text: FormsOrText): string {
  const canonical =
    typeof text === 'string'
      ? text
      : JSON.stringify(Object.fromEntries(Object.entries(text).sort(([a], [b]) => a.localeCompare(b))));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Whether an override still fits its key's reference after the reference moved
 * (research R6), with the contracts' parser:
 *
 *   - the shape is the reference's (message ↔ plural is incompatible);
 *   - every placeholder it uses is offered — the union over the shipped
 *     languages' forms, plus `count` for a plural group; omitting one is fine;
 *   - each form's tag multiset equals the reference form's (the same category,
 *     else `other`, English first), order irrelevant;
 *   - it parses as an override (no stray markup, well-formed tags).
 */
export function compatibilityOf(
  override: StatusSubject['override'],
  key: NonNullable<StatusSubject['key']>,
): 'compatible' | 'incompatible' {
  if (override.shape !== key.shape) return 'incompatible';
  const references = Object.entries(key.defaults)
    .sort(([a], [b]) => Number(b === 'en') - Number(a === 'en'))
    .map(([, value]) => (typeof value === 'string' ? { other: value } : value) as Readonly<Record<string, string>>);
  const offered = new Set<string>();
  for (const forms of references) {
    for (const text of Object.values(forms)) {
      const parsed = parseMessage(text);
      if (parsed.ok) for (const name of parsed.message.placeholders) offered.add(name);
    }
  }
  if (key.shape === 'plural') offered.add('count');

  for (const [form, text] of Object.entries(override.forms)) {
    const parsed = parseMessage(text, { mode: 'override' });
    if (!parsed.ok) return 'incompatible';
    for (const name of parsed.message.placeholders) if (!offered.has(name)) return 'incompatible';
    const referenceText =
      references.find((forms) => forms[form] !== undefined)?.[form] ??
      references.find((forms) => forms.other !== undefined)?.other;
    const reference = referenceText === undefined ? undefined : parseMessage(referenceText);
    const referenceTags = reference?.ok ? reference.message.tags : new Map<string, number>();
    if (!tagMultisetsEqual(parsed.message.tags, referenceTags)) return 'incompatible';
  }
  return 'compatible';
}

export function deriveOverrideStatus(subject: StatusSubject): TranslationOverrideStatus {
  const { override, key, inherited } = subject;
  if (key === null || inherited === null) return 'orphaned';
  if (override.salesChannelId !== null && !subject.channelExists) return 'orphaned';
  if (override.shape !== key.shape) return 'incompatible';
  if (baseHashOf(inherited) === override.baseHash) return 'current';
  return compatibilityOf(override, key) === 'compatible' ? 'base_changed' : 'incompatible';
}

// ---------------------------------------------------------------------------
// The deriver — re-reads the rows and writes the statuses.
// ---------------------------------------------------------------------------

export interface OverrideStatusScope {
  /** One surface; both when absent. */
  readonly surface?: TranslationSurface;
  readonly namespace?: string;
  readonly key?: string;
  readonly language?: string;
}

export interface OverrideStatusDeriverDeps {
  readonly em: () => EntityManager;
  /** Which of the given sales-channel ids still exist. */
  readonly channelExists: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** The overlay override layer (layer 3) of `(language, namespace)`, when one applies. */
  readonly overlay?: (language: string, namespace: string) => TranslationBundleEntries | undefined;
  /**
   * Called for an override whose status could not be derived; its stored
   * status is left as it was and the run goes on with the next one.
   */
  readonly onOverrideFailed?: (override: OverrideIdentity, error: unknown) => void;
  /**
   * The storefront catalogue per translation language (spec 206 WP-7), or
   * `null` when the storefront was never read. Without one, storefront rows
   * are left as stored: an absent catalogue is not an empty one, and reading
   * it as empty would orphan every storefront override.
   */
  readonly storefrontCatalogue?: () => Promise<ReadonlyMap<string, TranslationBundleEntries> | null>;
}

/** Which override a derivation failure is about. */
export interface OverrideIdentity {
  readonly id: string;
  readonly namespace: string;
  readonly key: string;
  readonly language: string;
  readonly salesChannelId: string | null;
}

interface OverrideRow {
  id: string;
  surface: TranslationSurface;
  namespace: string;
  key: string;
  language: string;
  sales_channel_id: string | null;
  shape: TranslationShape;
  forms: Record<string, string>;
  base_hash: string;
  status: TranslationOverrideStatus;
  revision: number;
}

export interface OverrideStatusRunResult {
  /** Rows whose status changed, by new status. */
  readonly changed: Readonly<Partial<Record<TranslationOverrideStatus, number>>>;
  /** `(namespace, language)` pairs with a changed row. */
  readonly touched: ReadonlyArray<{
    readonly surface: TranslationSurface;
    readonly namespace: string;
    readonly language: string;
    readonly salesChannelId: string | null;
  }>;
  /** Overrides whose status could not be derived and was left as stored. */
  readonly failed: number;
}

export class OverrideStatusDeriver {
  constructor(private readonly deps: OverrideStatusDeriverDeps) {}

  async run(scope: OverrideStatusScope = {}): Promise<OverrideStatusRunResult> {
    const em = this.deps.em();
    const storefront =
      scope.surface === 'platform' ? null : ((await this.deps.storefrontCatalogue?.()) ?? null);
    if (scope.surface === 'storefront' && storefront === null) return { changed: {}, touched: [], failed: 0 };
    const where: string[] = [];
    const params: unknown[] = [];
    if (scope.surface === 'platform' || storefront === null) where.push(`"surface" = 'platform'`);
    else if (scope.surface === 'storefront') where.push(`"surface" = 'storefront'`);
    if (scope.namespace !== undefined) {
      where.push(`"namespace" = ?`);
      params.push(scope.namespace);
    }
    if (scope.key !== undefined) {
      where.push(`"key" = ?`);
      params.push(scope.key);
    }
    if (scope.language !== undefined) {
      where.push(`"language" = ?`);
      params.push(scope.language);
    }
    const rows = (await em.execute(
      `select "id", "surface", "namespace", "key", "language", "sales_channel_id", "shape", "forms", "base_hash", "status", "revision" ` +
        `from "translation_overrides" where ${where.length === 0 ? 'true' : where.join(' and ')}`,
      params,
    )) as OverrideRow[];
    if (rows.length === 0) return { changed: {}, touched: [], failed: 0 };

    const namespaces = [...new Set(rows.filter((row) => row.surface !== 'storefront').map((row) => row.namespace))];
    const bundleRows = namespaces.length === 0 ? [] : (await em.execute(
      `select "module_id", "language_code", "entries" from "translation_bundles" ` +
        `where "module_id" in (${namespaces.map(() => '?').join(', ')})`,
      namespaces,
    )) as Array<{ module_id: string; language_code: string; entries: TranslationBundleEntries }>;
    const bundles = new Map<string, Map<string, TranslationBundleEntries>>();
    for (const row of bundleRows) {
      const byLanguage = bundles.get(row.module_id) ?? new Map<string, TranslationBundleEntries>();
      byLanguage.set(row.language_code, row.entries);
      bundles.set(row.module_id, byLanguage);
    }
    // The storefront's references sit under its one namespace, keyed apart
    // from every module id by the surface.
    const referencesOf = (row: OverrideRow): ReadonlyMap<string, TranslationBundleEntries> =>
      row.surface === 'storefront'
        ? (storefront ?? new Map<string, TranslationBundleEntries>())
        : (bundles.get(row.namespace) ?? new Map<string, TranslationBundleEntries>());

    const channelIds = [...new Set(rows.map((row) => row.sales_channel_id).filter((id): id is string => id !== null))];
    const liveChannels = channelIds.length > 0 ? await this.deps.channelExists(channelIds) : new Set<string>();

    // Instance rows first: a channel row inherits the instance row's text when
    // that row applies, and its status is decided in this same run.
    const ordered = [...rows].sort((a, b) => Number(a.sales_channel_id !== null) - Number(b.sales_channel_id !== null));
    const instanceStatus = new Map<string, { row: OverrideRow; status: TranslationOverrideStatus }>();
    const next = new Map<TranslationOverrideStatus, OverrideRow[]>();
    let failed = 0;

    for (const row of ordered) {
      let status: TranslationOverrideStatus;
      try {
        status = this.statusOf(row, referencesOf(row), liveChannels, instanceStatus);
      } catch (error) {
        failed += 1;
        this.deps.onOverrideFailed?.(
          {
            id: row.id,
            namespace: row.namespace,
            key: row.key,
            language: row.language,
            salesChannelId: row.sales_channel_id,
          },
          error,
        );
        continue;
      }
      if (row.sales_channel_id === null) {
        instanceStatus.set(`${row.surface}\u0000${row.namespace}\u0000${row.key}\u0000${row.language}`, { row, status });
      }
      if (status !== row.status) {
        const list = next.get(status) ?? [];
        list.push(row);
        next.set(status, list);
      }
    }
    return this.write(em, next, failed);
  }

  private statusOf(
    row: OverrideRow,
    byLanguage: ReadonlyMap<string, TranslationBundleEntries>,
    liveChannels: ReadonlySet<string>,
    instanceStatus: ReadonlyMap<string, { row: OverrideRow; status: TranslationOverrideStatus }>,
  ): TranslationOverrideStatus {
    const key = keyReferenceOf(byLanguage, row.key);
    let inherited: FormsOrText | null = null;
    if (key !== null) {
      const instance =
        row.sales_channel_id === null
          ? undefined
          : instanceStatus.get(`${row.surface}\u0000${row.namespace}\u0000${row.key}\u0000${row.language}`);
      if (instance && isOverrideApplied(instance.status)) {
        inherited = instance.row.shape === 'plural' ? instance.row.forms : (instance.row.forms.other ?? null);
      } else {
        inherited = this.shippedText(row.namespace, row.key, row.language, key.shape, byLanguage);
      }
    }
    return deriveOverrideStatus({
      override: {
        shape: row.shape,
        forms: row.forms,
        baseHash: row.base_hash,
        salesChannelId: row.sales_channel_id,
      },
      key,
      inherited,
      channelExists: row.sales_channel_id === null || liveChannels.has(row.sales_channel_id),
    });
  }

  private async write(
    em: EntityManager,
    next: ReadonlyMap<TranslationOverrideStatus, OverrideRow[]>,
    failed: number,
  ): Promise<OverrideStatusRunResult> {
    const changed: Partial<Record<TranslationOverrideStatus, number>> = {};
    const touched = new Map<
      string,
      { surface: TranslationSurface; namespace: string; language: string; salesChannelId: string | null }
    >();
    for (const [status, candidates] of next) {
      // Not a Command: a derived column re-computed after a bundle or override
      // change — a system-invariant repair, not an operator write.
      //
      // The rows were read without a lock. Each write is a compare-and-set on
      // the revision read: a row an operator saved meanwhile (every Command
      // moves the revision) keeps the status that save gave it.
      const written = (await em.execute(
        `update "translation_overrides" set "status" = ? ` +
          `where ("id", "revision") in (${candidates.map(() => '(?, ?)').join(', ')}) returning "id"`,
        [status, ...candidates.flatMap((row) => [row.id, Number(row.revision)])],
      )) as Array<{ id: string }>;
      const writtenIds = new Set(written.map((row) => row.id));
      const changedRows = candidates.filter((row) => writtenIds.has(row.id));
      if (changedRows.length === 0) continue;
      changed[status] = changedRows.length;
      for (const row of changedRows) {
        touched.set(`${row.surface}\u0000${row.namespace}\u0000${row.language}\u0000${row.sales_channel_id ?? ''}`, {
          surface: row.surface,
          namespace: row.namespace,
          language: row.language,
          salesChannelId: row.sales_channel_id,
        });
      }
    }
    return { changed, touched: [...touched.values()], failed };
  }

  /** Layers 3 and 1 in the override's language, then English. */
  private shippedText(
    namespace: string,
    key: string,
    language: string,
    shape: TranslationShape,
    byLanguage: ReadonlyMap<string, TranslationBundleEntries>,
  ): FormsOrText | null {
    const chain: LanguageLayers[] = languageChain(language).map((code) => ({
      language: code,
      overlay: this.deps.overlay?.(code, namespace),
      default: byLanguage.get(code),
    }));
    if (shape === 'plural') return pluralUnitOf(chain, key)?.forms ?? null;
    return resolveTranslation(chain, key)?.text ?? null;
  }
}

/**
 * The key's reference across the shipped languages; `null` when no language
 * ships it. The shape follows the ruling on #2432: `key` is a plural group
 * only when the English bundle has `key.other` and a sibling category; a lone
 * `.other` is a message, read under its full key.
 */
export function keyReferenceOf(
  byLanguage: ReadonlyMap<string, TranslationBundleEntries>,
  key: string,
): StatusSubject['key'] {
  const english = byLanguage.get('en');
  if (english !== undefined && isSourcePluralGroup(english, key)) {
    const defaults: Record<string, Record<string, string>> = {};
    for (const [language, entries] of byLanguage) {
      const forms: Record<string, string> = {};
      for (const category of PLURAL_CATEGORIES) {
        const text = entries[`${key}.${category}`];
        if (text !== undefined) forms[category] = text;
      }
      if (forms['other'] !== undefined) defaults[language] = forms;
    }
    return { shape: 'plural', defaults };
  }
  // A suffixed key of a real group is never a message of its own.
  const split = splitPluralKey(key);
  if (split !== null && english !== undefined && isSourcePluralGroup(english, split.base)) return null;
  const messages: Record<string, string> = {};
  for (const [language, entries] of byLanguage) {
    if (Object.hasOwn(entries, key)) messages[language] = entries[key] as string;
  }
  return Object.keys(messages).length > 0 ? { shape: 'message', defaults: messages } : null;
}
