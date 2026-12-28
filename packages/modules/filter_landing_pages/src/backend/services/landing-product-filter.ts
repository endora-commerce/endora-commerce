import type { CanonicalLandingFilter, CatalogAttributeView, CatalogProductFilter } from '@endora-commerce/contracts';

/**
 * The landing filter as the catalogue's filter evaluation reads it: an `and` over the attributes.
 * A single value is matched by `in`. A multiselect stores an array, which `in` compares as one
 * text, so each wanted option is looked for as the quoted element it is in that text.
 *
 * One rule for every read that asks "which products does this landing page list": the editor's
 * counts (`LandingPageAdminService.validate`) and the emptiness record (`landing-page-index.ts`).
 */
export function landingProductFilter(filters: readonly CanonicalLandingFilter[], attributes: readonly CatalogAttributeView[]): CatalogProductFilter {
  const types = new Map(attributes.map((attribute) => [attribute.key, attribute.valueType]));
  return {
    kind: 'group',
    op: 'and',
    children: filters.map((filter): CatalogProductFilter => {
      const field = { kind: 'attribute' as const, key: filter.attributeKey };
      const type = types.get(filter.attributeKey);
      if (type === 'multiselect') {
        return {
          kind: 'group',
          op: 'or',
          children: filter.values.map((value) => ({ kind: 'condition' as const, field, op: 'contains' as const, values: [JSON.stringify(value)] })),
        };
      }
      return { kind: 'condition', field, op: 'in', values: type === 'boolean' ? filter.values.map((value) => value === 'true') : filter.values };
    }),
  };
}
