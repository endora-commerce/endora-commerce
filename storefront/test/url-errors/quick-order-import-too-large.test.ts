import { describe, expect, it } from 'vitest';
import { StorefrontApiError } from '../../lib/api/client';
import { QUICK_ORDER_ERRORS } from '../../lib/commerce-errors';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * A quick-order import refused before the file is read is `413 QUICK_ORDER_IMPORT_TOO_LARGE`,
 * its `details.code` the limit the file is over. The import lands on `/quick-order?problem=<code>`,
 * so the page names the code and each limit, without the figures a URL does not carry.
 */
function refusal(limit: string): StorefrontApiError {
  return new StorefrontApiError(413, 'QUICK_ORDER_IMPORT_TOO_LARGE', 'The file is too large to import.', undefined, {
    code: limit,
  });
}

describe('QUICK_ORDER_IMPORT_TOO_LARGE on the quick-order page', () => {
  it.each(['file_bytes', 'expanded_bytes', 'rows'])('carries the limit %s', (limit) => {
    expect(QUICK_ORDER_ERRORS.failureCode(refusal(limit), 'import_failed')).toBe(`QUICK_ORDER_IMPORT_TOO_LARGE.${limit}`);
  });

  it('falls back to the code itself for a limit it does not name', () => {
    expect(QUICK_ORDER_ERRORS.failureCode(refusal('other'), 'import_failed')).toBe('QUICK_ORDER_IMPORT_TOO_LARGE');
  });

  it.each(['en-US', 'pl-PL'] as const)('words every limit in %s', (locale) => {
    for (const code of ['QUICK_ORDER_IMPORT_TOO_LARGE', 'QUICK_ORDER_IMPORT_TOO_LARGE.rows']) {
      const key = QUICK_ORDER_ERRORS.errorKey(code)!;
      expect(key).toBe(`commerce.error.${code}`);
      expect(tForLocale(locale)(key)).not.toBe(key);
    }
  });
});
