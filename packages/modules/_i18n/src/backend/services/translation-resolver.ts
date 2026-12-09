/**
 * Spec 206 (FR-004, FR-008, FR-015, FR-042) — the layer resolver.
 *
 * Pure functions over the layers of one namespace, one entry per language of
 * the reader's chain. Top down, per language (`research.md` § R3):
 *
 *   5 channel override → 4 instance override → 3 overlay override → 1 owner bundle
 *
 * then the same in English, then nothing (`null` — the caller keeps its
 * `moduleId.key` placeholder). A reader with no channel has no `channel`
 * layer: the caller leaves it out.
 */

export type OverrideShape = 'message' | 'plural';
export type OverrideStatus = 'current' | 'base_changed' | 'incompatible' | 'orphaned';

/** One stored override, as the resolver sees it. */
export interface StoredOverride {
  readonly shape: OverrideShape;
  /** `{ other }` for a message; one entry per CLDR category for a plural. */
  readonly forms: Readonly<Record<string, string>>;
  readonly status: OverrideStatus;
}

/** Overrides of one namespace, keyed by base key (a plural group is stored once). */
export type OverrideLayer = ReadonlyMap<string, StoredOverride>;

/** A flat `key → text` record: an owner bundle or an overlay file. */
export type FlatLayer = Readonly<Record<string, string>>;

export interface LanguageLayers {
  readonly language: string;
  readonly channel?: OverrideLayer | undefined;
  readonly instance?: OverrideLayer | undefined;
  readonly overlay?: FlatLayer | undefined;
  readonly bundle?: FlatLayer | undefined;
}

export type TranslationLayer = 'channel' | 'instance' | 'overlay' | 'bundle';

export interface ResolvedTranslation {
  readonly text: string;
  readonly language: string;
  readonly layer: TranslationLayer;
}

export interface ResolvedPluralTranslation extends ResolvedTranslation {
  readonly category: string;
}

const PLURAL_CATEGORIES: ReadonlySet<string> = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** `current` and `base_changed` render; `incompatible` and `orphaned` are skipped (FR-042). */
export function isOverrideApplied(status: OverrideStatus): boolean {
  return status === 'current' || status === 'base_changed';
}

/** The reader language, then English. */
export function languageChain(language: string): string[] {
  return language === 'en' ? ['en'] : [language, 'en'];
}

/** The text an override layer holds for `key`, reading a suffixed key from a plural group. */
function fromOverrideLayer(layer: OverrideLayer | undefined, key: string): string | null {
  if (!layer) return null;
  const direct = layer.get(key);
  if (direct && isOverrideApplied(direct.status)) {
    return direct.forms.other ?? null;
  }
  const dot = key.lastIndexOf('.');
  if (dot <= 0) return null;
  const category = key.slice(dot + 1);
  if (!PLURAL_CATEGORIES.has(category)) return null;
  const group = layer.get(key.slice(0, dot));
  if (!group || group.shape !== 'plural' || !isOverrideApplied(group.status)) return null;
  return group.forms[category] ?? group.forms.other ?? null;
}

function fromFlatLayer(layer: FlatLayer | undefined, key: string): string | null {
  if (!layer) return null;
  return Object.prototype.hasOwnProperty.call(layer, key) ? (layer[key] ?? null) : null;
}

export function resolveTranslation(
  chain: readonly LanguageLayers[],
  key: string,
): ResolvedTranslation | null {
  for (const layers of chain) {
    const { language } = layers;
    const channel = fromOverrideLayer(layers.channel, key);
    if (channel !== null) return { text: channel, language, layer: 'channel' };
    const instance = fromOverrideLayer(layers.instance, key);
    if (instance !== null) return { text: instance, language, layer: 'instance' };
    const overlay = fromFlatLayer(layers.overlay, key);
    if (overlay !== null) return { text: overlay, language, layer: 'overlay' };
    const bundle = fromFlatLayer(layers.bundle, key);
    if (bundle !== null) return { text: bundle, language, layer: 'bundle' };
  }
  return null;
}

/** The CLDR category of `count` in `language`; `other` where the runtime has no rules for it. */
export function pluralCategoryOf(language: string, count: number): string {
  try {
    if (Intl.PluralRules.supportedLocalesOf([language]).length === 0) return 'other';
    return new Intl.PluralRules(language).select(count);
  } catch {
    return 'other';
  }
}

function groupFromOverrideLayer(
  layer: OverrideLayer | undefined,
  base: string,
): Readonly<Record<string, string>> | null {
  const group = layer?.get(base);
  if (!group || !isOverrideApplied(group.status) || group.forms.other === undefined) return null;
  return group.forms;
}

function groupFromFlatLayer(layer: FlatLayer | undefined, base: string): Record<string, string> | null {
  if (!layer || fromFlatLayer(layer, `${base}.other`) === null) return null;
  const forms: Record<string, string> = {};
  for (const category of PLURAL_CATEGORIES) {
    const text = fromFlatLayer(layer, `${base}.${category}`);
    if (text !== null) forms[category] = text;
  }
  return forms;
}

/** The unit a plural group resolves to: the top layer holding `K.other` in the first language that has it. */
export interface ResolvedPluralGroup {
  readonly forms: Readonly<Record<string, string>>;
  readonly language: string;
  readonly layer: TranslationLayer;
}

export function resolvePluralGroup(
  chain: readonly LanguageLayers[],
  base: string,
): ResolvedPluralGroup | null {
  for (const layers of chain) {
    const candidates: Array<[TranslationLayer, Readonly<Record<string, string>> | null]> = [
      ['channel', groupFromOverrideLayer(layers.channel, base)],
      ['instance', groupFromOverrideLayer(layers.instance, base)],
      ['overlay', groupFromFlatLayer(layers.overlay, base)],
      ['bundle', groupFromFlatLayer(layers.bundle, base)],
    ];
    for (const [layer, forms] of candidates) {
      if (forms) return { forms, language: layers.language, layer };
    }
  }
  return null;
}

/**
 * A plural group resolves as one unit (FR-015): the first language of the
 * chain that has `K.other` at any layer answers, its top layer holding the
 * group is the unit, and the form is chosen with that language's rules — a
 * form the unit lacks is its own `other`, never a lower layer's.
 */
export function resolvePluralTranslation(
  chain: readonly LanguageLayers[],
  base: string,
  count: number,
): ResolvedPluralTranslation | null {
  const group = resolvePluralGroup(chain, base);
  if (!group) return null;
  const wanted = pluralCategoryOf(group.language, count);
  const category = group.forms[wanted] !== undefined ? wanted : 'other';
  return { text: group.forms[category] as string, language: group.language, layer: group.layer, category };
}
