/**
 * `specs/205-quote-conversion-line-consolidation/` FR-001, FR-002 — the consolidation setting is
 * declared in this module's own group, boolean, off by default, visible on the generic Settings
 * screen under the ordinary settings permissions, and labelled in both bundles.
 */
import { describe, expect, it } from 'vitest';
import { QUOTE_REQUESTS_SETTING_CODES, manifest } from '../manifest.js';
import en from '../../i18n/en.json' with { type: 'json' };
import pl from '../../i18n/pl.json' with { type: 'json' };

const SETTING_DESCRIPTION_BUDGET = 120;

describe('quote_requests — the line consolidation setting', () => {
  const code = 'quote_requests.consolidate_lines_on_conversion';
  const declared = (manifest.settings?.settings ?? []).find((s) => s.code === code);

  it('is named by the module’s setting codes', () => {
    expect(QUOTE_REQUESTS_SETTING_CODES).toHaveProperty('CONSOLIDATE_LINES_ON_CONVERSION', code);
  });

  it('is a boolean of the module’s own group, off by default', () => {
    expect(declared).toBeDefined();
    expect(declared).toMatchObject({ groupCode: 'quote_requests', valueType: 'boolean', defaultValue: false });
    expect(declared?.name).toBe('Consolidate matching lines when a quote converts to a basket');
    expect(declared?.description).toBe(
      'Quote lines with the same product, variant, unit price and currency become one basket line with summed quantity.',
    );
  });

  it('declares the same name and description as the English bundle', () => {
    const labels = en as Record<string, string>;
    expect(declared?.name).toBe(labels[`settingLabels.${code}.name`]);
    expect(declared?.description).toBe(labels[`settingLabels.${code}.description`]);
  });

  it('is visible and guarded by the ordinary settings permissions only', () => {
    expect(declared?.hidden).not.toBe(true);
    expect(declared?.readPermission).toBeUndefined();
    expect(declared?.writePermission).toBeUndefined();
  });

  it.each([
    ['en', en],
    ['pl', pl],
  ] as const)('is labelled in the %s bundle', (_language, bundle) => {
    const labels = bundle as Record<string, string>;
    expect(labels[`settingLabels.${code}.name`]).toBeTruthy();
    expect(labels[`settingLabels.${code}.description`]).toBeTruthy();
  });

  it(`keeps the English description within ${SETTING_DESCRIPTION_BUDGET} characters`, () => {
    const description = (en as Record<string, string>)[`settingLabels.${code}.description`] ?? '';
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(SETTING_DESCRIPTION_BUDGET);
  });
});
