import type { AdminFormDeclaration, FormLayoutItem, FormLayoutSection } from '@endora-commerce/contracts';

/**
 * `specs/193-admin-form-extensions/` D-300.82 (FR-128) — the product editor's sections belong to
 * tabs, and an effective `position` is honoured only inside the tab of the field's declared
 * section. The form model and the operator layer know nothing of tabs: this map is `catalog`'s,
 * applied to the declared form's layout before the editor renders it.
 *
 * - A field laid out in a section of another tab than its declared section's keeps its declared
 *   section and order. Without this a field moved onto Media from Details, or the other way,
 *   vanished from both tabs.
 * - A slot laid out on Media or Attributes renders after the last Details field: slot fields are
 *   the product's, written at Global with the editor's one Save, and the Details tab is where the
 *   editor lays them out.
 *
 * What was kept is reported, so the tab can say so.
 */
export type ProductEditorFormTab = 'details' | 'media' | 'attributes';

export const PRODUCT_FORM_SECTION_TABS: Readonly<Record<string, ProductEditorFormTab>> = {
  identity: 'details',
  content: 'details',
  availability: 'details',
  categories: 'details',
  media: 'media',
  attributes: 'attributes',
};

/** A field or slot the editor did not follow, and the section the layout placed it in. */
export interface KeptItem {
  /** A core key, or a slot's wire key `<moduleId>.<key>`. */
  readonly key: string;
  /** The section of the form the layout put it in, on another tab. */
  readonly placedIn: string;
}

/** What a layout move across tabs left where it was declared. */
export interface KeptOnTab {
  /** Core keys moved to another tab, kept in their declared section. */
  readonly fields: readonly KeptItem[];
  /**
   * Slots laid out on Media or Attributes, rendered after the last Details field — a slot
   * anchored on a field moved across tabs included, since it was laid out beside that field.
   */
  readonly slots: readonly KeptItem[];
}

const tabOf = (section: string): ProductEditorFormTab => PRODUCT_FORM_SECTION_TABS[section] ?? 'details';

export function keepWithinTabs(
  form: Pick<AdminFormDeclaration, 'sections'>,
  laid: readonly FormLayoutSection[],
): { sections: FormLayoutSection[]; kept: KeptOnTab } {
  const declaredSection = new Map<string, string>();
  const declaredIndex = new Map<string, number>();
  for (const section of form.sections) {
    section.keys.forEach((key, index) => {
      declaredSection.set(key, section.key);
      declaredIndex.set(key, index);
    });
  }

  const items = new Map<string, FormLayoutItem[]>(laid.map((section) => [section.key, [...section.items]]));
  const keptFields: KeptItem[] = [];
  const keptSlots: { item: FormLayoutItem; placedIn: string }[] = [];

  // 1. A field on another tab than its declared section's goes back to that section.
  const returning: FormLayoutItem[] = [];
  for (const section of laid) {
    const own = items.get(section.key)!;
    for (const item of section.items) {
      if (item.kind !== 'field') continue;
      const home = declaredSection.get(item.key);
      if (home === undefined || tabOf(home) === tabOf(section.key)) continue;
      own.splice(own.indexOf(item), 1);
      returning.push(item);
      keptFields.push({ key: item.key, placedIn: section.key });
    }
  }
  for (const item of returning) {
    const home = declaredSection.get(item.key)!;
    const target = items.get(home) ?? [];
    items.set(home, target);
    const index = declaredIndex.get(item.key)!;
    // Before the first field declared after it in the same section; else at the end.
    const at = target.findIndex((other) => other.kind === 'field' && declaredSection.get(other.key) === home && declaredIndex.get(other.key)! > index);
    target.splice(at === -1 ? target.length : at, 0, item);
  }

  // 2. A slot on Media or Attributes goes after the last Details field.
  for (const section of form.sections) {
    if (tabOf(section.key) === 'details') continue;
    const own = items.get(section.key);
    if (own === undefined) continue;
    for (const item of [...own]) {
      if (item.kind !== 'slot') continue;
      own.splice(own.indexOf(item), 1);
      keptSlots.push({ item, placedIn: section.key });
    }
  }
  if (keptSlots.length > 0) {
    const details = form.sections.filter((section) => tabOf(section.key) === 'details').map((section) => section.key);
    const last = [...details].reverse().find((key) => (items.get(key)?.length ?? 0) > 0) ?? details[details.length - 1]!;
    items.set(last, [...(items.get(last) ?? []), ...keptSlots.map((kept) => kept.item)]);
  }

  if (keptFields.length === 0 && keptSlots.length === 0) return { sections: [...laid], kept: { fields: [], slots: [] } };
  // Sections in declared order; one left with no item is dropped, as the layout drops it.
  const sections = form.sections
    .map((section) => ({ key: section.key, items: items.get(section.key) ?? [] }))
    .filter((section) => section.items.length > 0);
  return { sections, kept: { fields: keptFields, slots: keptSlots.map((kept) => ({ key: kept.item.key, placedIn: kept.placedIn })) } };
}
