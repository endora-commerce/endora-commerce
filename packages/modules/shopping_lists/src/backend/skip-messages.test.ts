import { readFileSync } from 'node:fs';
import { conversionSkipSchema } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';

/** Issue #2143 — every reason a list's item is skipped for has a sentence in this module's bundle. */
describe('the sentences of a skipped item', () => {
  it.each(['en', 'pl'])('has one for every reason (%s)', (language) => {
    const url = new URL(`../../i18n/${language}.json`, import.meta.url);
    const bundle = JSON.parse(readFileSync(url, 'utf8')) as Record<string, string>;
    for (const reason of conversionSkipSchema.shape.reason.options) {
      expect(bundle[`conversionSkip.${reason}`], reason).toMatch(/\S/);
    }
  });
});
