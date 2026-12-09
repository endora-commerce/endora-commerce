import {
  PLURAL_CATEGORIES,
  isSourcePluralGroup,
  resolvePluralGroup,
  splitPluralKey,
  type PluralCategory,
  type PluralForms,
  type TranslationLayer,
  type TranslationOverrideStatus,
  type TranslationShape,
} from '@endora-commerce/contracts';

/**
 * Spec 206 (FR-004, FR-008, FR-015, FR-042) — the layer resolver.
 *
 * Pure functions over the layers of one namespace, one entry per language of
 * the reader's chain. Top down, per language (`research.md` § R3):
 *
 *   5 channel override → 4 instance override → 3 overlay override → 1 default
 *
 * then the same in English, then nothing (`null` — the caller keeps its
 * `moduleId.key` placeholder). A reader with no channel has no `channel`
 * layer: the caller leaves it out. Layer names are the contracts'
 * `TranslationLayer` (`default` is the owning module's bundle).
 */

/** One stored override, as the resolver sees it. */
export interface StoredOverride {
  readonly shape: TranslationShape;
  /** `{ other }` for a message; one entry per CLDR category for a plural. */
  readonly forms: Readonly<Record<string, string>>;
  readonly status: TranslationOverrideStatus;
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
  /** Layer 1 — the owning module's bundle. */
  readonly default?: FlatLayer | undefined;
}

export interface ResolvedTranslation {
  readonly text: string;
  readonly language: string;
  readonly layer: TranslationLayer;
}

export interface ResolvedPluralTranslation extends ResolvedTranslation {
  readonly category: PluralCategory;
}

/**
 * Whether the chain's English default says `base` is **not** a plural group
 * although it ships `base.other` — the lone `.other` the ruling on #2432 makes
 * a message (`isSourcePluralGroup`, contracts). A chain without an English
 * default says nothing either way.
 */
function isLoneOther(chain: readonly LanguageLayers[], base: string): boolean {
  const english = chain.find((layers) => layers.language === 'en')?.default;
  return english !== undefined && Object.hasOwn(english, `${base}.other`) && !isSourcePluralGroup(english, base);
}

/** `current` and `base_changed` render; `incompatible` and `orphaned` are skipped (FR-042). */
export function isOverrideApplied(status: TranslationOverrideStatus): boolean {
  return status === 'current' || status === 'base_changed';
}

/** The reader language, then English. */
export function languageChain(language: string): string[] {
  return language === 'en' ? ['en'] : [language, 'en'];
}

/**
 * The text an override layer holds for `key`, reading a suffixed key from a
 * plural group stored under its base — unless the base is no group at all.
 */
function fromOverrideLayer(layer: OverrideLayer | undefined, key: string, groupAllowed: boolean): string | null {
  if (!layer) return null;
  const direct = layer.get(key);
  if (direct && isOverrideApplied(direct.status)) {
    return direct.forms.other ?? null;
  }
  const split = groupAllowed ? splitPluralKey(key) : null;
  if (split === null) return null;
  const group = layer.get(split.base);
  if (!group || group.shape !== 'plural' || !isOverrideApplied(group.status)) return null;
  return group.forms[split.category] ?? group.forms.other ?? null;
}

function fromFlatLayer(layer: FlatLayer | undefined, key: string): string | null {
  if (!layer) return null;
  return Object.hasOwn(layer, key) ? (layer[key] ?? null) : null;
}

export function resolveTranslation(
  chain: readonly LanguageLayers[],
  key: string,
): ResolvedTranslation | null {
  const split = splitPluralKey(key);
  const groupAllowed = split !== null && !isLoneOther(chain, split.base);
  for (const layers of chain) {
    const { language } = layers;
    const channel = fromOverrideLayer(layers.channel, key, groupAllowed);
    if (channel !== null) return { text: channel, language, layer: 'channel' };
    const instance = fromOverrideLayer(layers.instance, key, groupAllowed);
    if (instance !== null) return { text: instance, language, layer: 'instance' };
    const overlay = fromFlatLayer(layers.overlay, key);
    if (overlay !== null) return { text: overlay, language, layer: 'overlay' };
    const fallback = fromFlatLayer(layers.default, key);
    if (fallback !== null) return { text: fallback, language, layer: 'default' };
  }
  return null;
}

function groupFromOverrideLayer(layer: OverrideLayer | undefined, base: string): PluralForms | null {
  const group = layer?.get(base);
  if (!group || group.shape !== 'plural' || !isOverrideApplied(group.status) || group.forms.other === undefined) {
    return null;
  }
  return group.forms as PluralForms;
}

function groupFromFlatLayer(layer: FlatLayer | undefined, base: string): PluralForms | null {
  if (!layer || fromFlatLayer(layer, `${base}.other`) === null) return null;
  const forms: Partial<Record<PluralCategory, string>> = {};
  for (const category of PLURAL_CATEGORIES) {
    const text = fromFlatLayer(layer, `${base}.${category}`);
    if (text !== null) forms[category] = text;
  }
  return forms;
}

/** The unit a plural group resolves to in one language: its top layer holding `K.other`. */
export interface PluralUnit {
  readonly forms: PluralForms;
  readonly language: string;
  readonly layer: TranslationLayer;
}

function unitIn(layers: LanguageLayers, base: string): PluralUnit | null {
  const candidates: Array<[TranslationLayer, PluralForms | null]> = [
    ['channel', groupFromOverrideLayer(layers.channel, base)],
    ['instance', groupFromOverrideLayer(layers.instance, base)],
    ['overlay', groupFromFlatLayer(layers.overlay, base)],
    ['default', groupFromFlatLayer(layers.default, base)],
  ];
  for (const [layer, forms] of candidates) {
    if (forms) return { forms, language: layers.language, layer };
  }
  return null;
}

/** The unit of the first language of the chain that has the group; `null` for a lone `.other`. */
export function pluralUnitOf(chain: readonly LanguageLayers[], base: string): PluralUnit | null {
  if (isLoneOther(chain, base)) return null;
  for (const layers of chain) {
    const unit = unitIn(layers, base);
    if (unit) return unit;
  }
  return null;
}

/**
 * A plural group resolves as one unit (FR-015), on the contracts'
 * `resolvePluralGroup`: the first language of the chain that has `K.other` at
 * any layer answers, its top layer holding the group is the unit, and the form
 * is chosen with that language's rules — a form the unit lacks is its own
 * `other`, never a lower layer's. A lone `.other` is a message, not a group.
 */
export function resolvePluralTranslation(
  chain: readonly LanguageLayers[],
  base: string,
  count: number,
): ResolvedPluralTranslation | null {
  if (isLoneOther(chain, base)) return null;
  const units = new Map<string, PluralUnit>();
  for (const layers of chain) {
    const unit = unitIn(layers, base);
    if (unit && !units.has(layers.language)) units.set(layers.language, unit);
  }
  const resolved = resolvePluralGroup(
    chain.map((layers) => layers.language),
    (language) => units.get(language)?.forms,
    count,
  );
  if (!resolved) return null;
  const layer = units.get(resolved.language)!.layer;
  return { text: resolved.text, language: resolved.language, layer, category: resolved.category };
}
