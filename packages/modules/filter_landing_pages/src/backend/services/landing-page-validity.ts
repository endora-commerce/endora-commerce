import type { CatalogAttributeView, LandingAttributeValueType, LandingFilter } from '@endora-commerce/contracts';

/**
 * What makes a filter value usable on a landing page (`specs/218-filter-landing-pages/` FR-002,
 * ruling OQ-4): its attribute exists, is filterable and is value-based — select, multiselect, enum
 * or boolean — and the value is one of its options (`true` / `false` for a boolean). Values are
 * compared exactly: `BOSCH` and `bosch` are two options (research R-3). Pure; the attributes come
 * from `catalogAttributeReadPort`.
 */

export const LANDING_ATTRIBUTE_VALUE_TYPES: readonly LandingAttributeValueType[] = ['select', 'multiselect', 'enum', 'boolean'];

const BOOLEAN_VALUES = ['true', 'false'] as const;

export type LandingFilterProblemReason =
  | 'attribute_missing'
  | 'attribute_not_filterable'
  | 'attribute_type_unsupported'
  | 'value_missing';

export interface LandingFilterProblem {
  /** The request path of the offending input: `filters.<i>.attributeKey` or `filters.<i>.values.<j>`. */
  readonly field: string;
  readonly attributeKey: string;
  readonly value?: string;
  readonly reason: LandingFilterProblemReason;
}

export function isLandingAttributeValueType(valueType: string): valueType is LandingAttributeValueType {
  return (LANDING_ATTRIBUTE_VALUE_TYPES as readonly string[]).includes(valueType);
}

/** The values an attribute can be filtered by on a landing page, in its own order. */
export function landingAttributeValues(attribute: CatalogAttributeView): readonly string[] {
  return attribute.valueType === 'boolean' ? BOOLEAN_VALUES : attribute.options.map((option) => option.value);
}

/** Every problem of `filters` against `attributes`, in input order; empty when all are usable. */
export function landingFilterProblems(filters: readonly LandingFilter[], attributes: readonly CatalogAttributeView[]): LandingFilterProblem[] {
  const byKey = new Map(attributes.map((attribute) => [attribute.key, attribute]));
  const problems: LandingFilterProblem[] = [];
  filters.forEach((filter, index) => {
    const attribute = byKey.get(filter.attributeKey);
    const field = `filters.${index}.attributeKey`;
    if (attribute === undefined) {
      problems.push({ field, attributeKey: filter.attributeKey, reason: 'attribute_missing' });
      return;
    }
    if (!attribute.isFilterable) {
      problems.push({ field, attributeKey: filter.attributeKey, reason: 'attribute_not_filterable' });
      return;
    }
    if (!isLandingAttributeValueType(attribute.valueType)) {
      problems.push({ field, attributeKey: filter.attributeKey, reason: 'attribute_type_unsupported' });
      return;
    }
    const allowed = new Set(landingAttributeValues(attribute));
    filter.values.forEach((value, valueIndex) => {
      if (!allowed.has(value)) {
        problems.push({ field: `filters.${index}.values.${valueIndex}`, attributeKey: filter.attributeKey, value, reason: 'value_missing' });
      }
    });
  });
  return problems;
}
