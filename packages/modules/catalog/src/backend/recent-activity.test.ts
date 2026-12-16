import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRODUCT_BULK_UPDATE_RESTORE_ACTION } from './commands/product-hook-data.js';
import { recentActivity } from '../manifest.js';

/**
 * Spec 202 (FR-059) and `specs/193-admin-form-extensions/` FR-113 — a bulk edit's Restore audits
 * as `product.bulk_update.restore`, its own unhookable Command, where it used to audit as
 * `product.restore`. The dashboard's Recent Activity lists only the actions catalog declares, so
 * the bulk restore is declared beside the single one, or it would drop off the card.
 *
 * Under `backend/` rather than beside `manifest.ts`: only the manifest is published at the
 * package's root subpath, and `manifests:generate` refuses a sibling file there.
 */

function bundle(language: 'en' | 'pl'): Record<string, string> {
  const url = new URL(`../../i18n/${language}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, string>;
}

describe('catalog recent activity', () => {
  it('declares the bulk restore beside the single restore, read with the same verb', () => {
    expect(PRODUCT_BULK_UPDATE_RESTORE_ACTION).toBe('product.bulk_update.restore');
    const actions = recentActivity.entries.map((e) => e.action);
    expect(actions).toContain('product.restore');
    expect(actions).toContain(PRODUCT_BULK_UPDATE_RESTORE_ACTION);
    const single = recentActivity.entries.find((e) => e.action === 'product.restore');
    const bulk = recentActivity.entries.find((e) => e.action === PRODUCT_BULK_UPDATE_RESTORE_ACTION);
    expect(bulk).toEqual({ ...single, action: PRODUCT_BULK_UPDATE_RESTORE_ACTION });
  });

  it.each(['en', 'pl'] as const)('has a %s verb for every declared entry', (language) => {
    const messages = bundle(language);
    for (const entry of recentActivity.entries) {
      expect(messages[entry.labelKey], entry.labelKey).toBeTruthy();
    }
  });
});
