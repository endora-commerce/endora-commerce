import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { TranslationBundleEntries } from '@endora-commerce/contracts';
import {
  languageChain,
  isOverrideApplied,
  resolvePluralGroup,
  resolveTranslation,
  type LanguageLayers,
  type OverrideShape,
  type OverrideStatus,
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
    readonly shape: OverrideShape;
    readonly forms: Readonly<Record<string, string>>;
    readonly baseHash: string;
    readonly salesChannelId: string | null;
  };
  /** The key's reference — its shipped defaults per language — or `null` when the key is gone. */
  readonly key: {
    readonly shape: OverrideShape;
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

/** Raised where a decision needs the message parser spec 206 WP-1 ships. */
export class MessageParserUnavailableError extends Error {
  constructor(what: string) {
    super(`[i18n] ${what} needs the message parser (spec 206 WP-1, parseMessage) — not implemented yet`);
    this.name = 'MessageParserUnavailableError';
  }
}

/**
 * Whether an override still fits its key's reference after the reference moved.
 *
 * The shape comparison needs nothing more. The placeholder set (the union over
 * the shipped languages, plus `count` for a plural group) and the tag set need
 * the ICU-subset parser of WP-1 (`parseMessage`); until it lands this answers
 * by throwing rather than with a second, divergent parser.
 */
export function compatibilityOf(
  override: StatusSubject['override'],
  key: NonNullable<StatusSubject['key']>,
): 'compatible' | 'incompatible' {
  if (override.shape !== key.shape) return 'incompatible';
  throw new MessageParserUnavailableError('comparing an override with its moved default');
}

export function deriveOverrideStatus(subject: StatusSubject): OverrideStatus {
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
}

interface OverrideRow {
  id: string;
  namespace: string;
  key: string;
  language: string;
  sales_channel_id: string | null;
  shape: OverrideShape;
  forms: Record<string, string>;
  base_hash: string;
  status: OverrideStatus;
}

export interface OverrideStatusRunResult {
  /** Rows whose status changed, by new status. */
  readonly changed: Readonly<Partial<Record<OverrideStatus, number>>>;
  /** `(namespace, language)` pairs with a changed row. */
  readonly touched: ReadonlyArray<{ readonly namespace: string; readonly language: string; readonly salesChannelId: string | null }>;
}

const PLURAL_SUFFIX = /\.(zero|one|two|few|many|other)$/;

export class OverrideStatusDeriver {
  constructor(private readonly deps: OverrideStatusDeriverDeps) {}

  async run(scope: OverrideStatusScope = {}): Promise<OverrideStatusRunResult> {
    const em = this.deps.em();
    const where: string[] = [`"surface" = 'platform'`];
    const params: unknown[] = [];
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
      `select "id", "namespace", "key", "language", "sales_channel_id", "shape", "forms", "base_hash", "status" ` +
        `from "translation_overrides" where ${where.join(' and ')}`,
      params,
    )) as OverrideRow[];
    if (rows.length === 0) return { changed: {}, touched: [] };

    const namespaces = [...new Set(rows.map((row) => row.namespace))];
    const bundleRows = (await em.execute(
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

    const channelIds = [...new Set(rows.map((row) => row.sales_channel_id).filter((id): id is string => id !== null))];
    const liveChannels = channelIds.length > 0 ? await this.deps.channelExists(channelIds) : new Set<string>();

    // Instance rows first: a channel row inherits the instance row's text when
    // that row applies, and its status is decided in this same run.
    const ordered = [...rows].sort((a, b) => Number(a.sales_channel_id !== null) - Number(b.sales_channel_id !== null));
    const instanceStatus = new Map<string, { row: OverrideRow; status: OverrideStatus }>();
    const next = new Map<OverrideStatus, OverrideRow[]>();

    for (const row of ordered) {
      const byLanguage = bundles.get(row.namespace) ?? new Map<string, TranslationBundleEntries>();
      const key = referenceOf(byLanguage, row.key);
      let inherited: FormsOrText | null = null;
      if (key !== null) {
        const instance =
          row.sales_channel_id === null ? undefined : instanceStatus.get(`${row.namespace}\u0000${row.key}\u0000${row.language}`);
        if (instance && isOverrideApplied(instance.status)) {
          inherited = instance.row.shape === 'plural' ? instance.row.forms : (instance.row.forms.other ?? null);
        } else {
          inherited = this.shippedText(row.namespace, row.key, row.language, key.shape, byLanguage);
        }
      }
      const status = deriveOverrideStatus({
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
      if (row.sales_channel_id === null) {
        instanceStatus.set(`${row.namespace}\u0000${row.key}\u0000${row.language}`, { row, status });
      }
      if (status !== row.status) {
        const list = next.get(status) ?? [];
        list.push(row);
        next.set(status, list);
      }
    }

    const changed: Partial<Record<OverrideStatus, number>> = {};
    const touched = new Map<string, { namespace: string; language: string; salesChannelId: string | null }>();
    for (const [status, changedRows] of next) {
      // command-coverage-ignore: a derived column re-computed after a bundle or
      // override change — a system-invariant repair, not an operator write.
      await em.execute(
        `update "translation_overrides" set "status" = ? where "id" in (${changedRows.map(() => '?').join(', ')})`,
        [status, ...changedRows.map((row) => row.id)],
      );
      changed[status] = changedRows.length;
      for (const row of changedRows) {
        touched.set(`${row.namespace}\u0000${row.language}\u0000${row.sales_channel_id ?? ''}`, {
          namespace: row.namespace,
          language: row.language,
          salesChannelId: row.sales_channel_id,
        });
      }
    }
    return { changed, touched: [...touched.values()] };
  }

  /** Layers 3 and 1 in the override's language, then English. */
  private shippedText(
    namespace: string,
    key: string,
    language: string,
    shape: OverrideShape,
    byLanguage: ReadonlyMap<string, TranslationBundleEntries>,
  ): FormsOrText | null {
    const chain: LanguageLayers[] = languageChain(language).map((code) => ({
      language: code,
      overlay: this.deps.overlay?.(code, namespace),
      bundle: byLanguage.get(code),
    }));
    if (shape === 'plural') return resolvePluralGroup(chain, key)?.forms ?? null;
    return resolveTranslation(chain, key)?.text ?? null;
  }
}

/** The key's reference across the shipped languages; `null` when no language ships it. */
function referenceOf(
  byLanguage: ReadonlyMap<string, TranslationBundleEntries>,
  key: string,
): StatusSubject['key'] {
  if (PLURAL_SUFFIX.test(key)) return null;
  const messages: Record<string, string> = {};
  const plurals: Record<string, Record<string, string>> = {};
  for (const [language, entries] of byLanguage) {
    if (Object.prototype.hasOwnProperty.call(entries, key)) messages[language] = entries[key] as string;
    if (Object.prototype.hasOwnProperty.call(entries, `${key}.other`)) {
      const forms: Record<string, string> = {};
      for (const [entryKey, text] of Object.entries(entries)) {
        if (entryKey.startsWith(`${key}.`) && PLURAL_SUFFIX.test(entryKey) && entryKey.lastIndexOf('.') === key.length) {
          forms[entryKey.slice(key.length + 1)] = text;
        }
      }
      plurals[language] = forms;
    }
  }
  if (Object.keys(messages).length > 0) return { shape: 'message', defaults: messages };
  if (Object.keys(plurals).length > 0) return { shape: 'plural', defaults: plurals };
  return null;
}
