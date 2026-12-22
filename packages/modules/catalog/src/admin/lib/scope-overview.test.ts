import { describe, expect, it } from 'vitest';
import { describeOverviewField } from './scope-overview.js';

/**
 * Spec 220 T034 — the scope overview names the product page directives in the operator's words, as it
 * names the five SEO metadata fields.
 */
describe('describeOverviewField — SEO fields', () => {
  const t = (key: string) => `<${key}>`;

  it.each([
    ['seo:title', 'seoTitle'],
    ['seo:robots', 'seoRobots'],
    ['seo:canonical', 'seoCanonical'],
  ])('names %s', (field, key) => {
    expect(describeOverviewField(field, t, () => null)).toBe(`<productEditor.scopeOverview.field.${key}>`);
  });
});
