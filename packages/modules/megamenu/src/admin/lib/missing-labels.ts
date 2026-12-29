import { MEGAMENU_LABEL_INHERITING_KINDS, type MegamenuItem } from '@endora-commerce/contracts';

const isFilled = (value: string | undefined): value is string => (value ?? '').trim() !== '';

/** Media and embeds show no text; a category or a page lends its own name. Every other kind needs a label. */
function needsLabel(item: MegamenuItem): boolean {
  return !MEGAMENU_LABEL_INHERITING_KINDS.has(item.kind) && item.kind !== 'asset' && item.kind !== 'cms-block-embed';
}

export interface MissingLabels {
  language: string;
  /** Each item by the label it does have, in whichever language that is. */
  items: string[];
}

/** The items the storefront has no label for in each of `languages`; a language with none is left out. */
export function missingLabels(items: readonly MegamenuItem[], languages: readonly string[], noLabel: string): MissingLabels[] {
  const needing = items.filter(needsLabel);
  return languages.flatMap((language) => {
    const missing = needing
      .filter((item) => !isFilled(item.labels[language]))
      .map((item) => Object.values(item.labels).find(isFilled) ?? noLabel);
    return missing.length === 0 ? [] : [{ language, items: missing }];
  });
}
