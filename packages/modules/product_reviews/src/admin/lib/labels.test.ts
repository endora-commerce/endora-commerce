import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEW_ADMIN_SORTS,
  PRODUCT_REVIEW_REDACTION_REASONS,
  PRODUCT_REVIEW_REJECTION_REASONS,
  PRODUCT_REVIEW_REPORT_REASONS,
  PRODUCT_REVIEW_SOURCES,
  PRODUCT_REVIEW_STATUSES,
} from '@endora-commerce/contracts';
import type { EnumLabels } from '@endora-commerce/admin-kit/lib';
import {
  redactionReasonLabels,
  rejectionReasonLabels,
  reportReasonLabels,
  reviewSortLabels,
  reviewSourceLabels,
  reviewStatusLabels,
  reviewStatusTabLabels,
  verificationLabels,
} from './labels.js';
import { REVIEW_STATUS_TABS } from './review-list.js';

/**
 * The review screens' enum labels (`specs/215-product-reviews/contracts/admin-surfaces.md` §2, issue
 * #1434): every value of each published vocabulary has a label, in both shipped languages.
 */

const I18N_ROOT = new URL('../../../i18n/', import.meta.url);
const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`${language}.json`, I18N_ROOT), 'utf8')) as Record<string, string>;

const MAPS: ReadonlyArray<readonly [string, EnumLabels<string>, readonly string[]]> = [
  ['status', reviewStatusLabels, PRODUCT_REVIEW_STATUSES],
  ['status tab', reviewStatusTabLabels, REVIEW_STATUS_TABS],
  ['rejection reason', rejectionReasonLabels, PRODUCT_REVIEW_REJECTION_REASONS],
  ['report reason', reportReasonLabels, PRODUCT_REVIEW_REPORT_REASONS],
  ['redaction reason', redactionReasonLabels, PRODUCT_REVIEW_REDACTION_REASONS],
  ['source', reviewSourceLabels, PRODUCT_REVIEW_SOURCES],
  ['verification', verificationLabels, ['order', 'source', 'none']],
  ['sort', reviewSortLabels, PRODUCT_REVIEW_ADMIN_SORTS],
];

describe('product review enum labels', () => {
  it.each(MAPS)('declares every %s value', (_name, labels, values) => {
    expect([...labels.values].sort()).toEqual([...values].sort());
  });

  it.each(['en', 'pl'] as const)('labels every value in %s, never as its key', (language) => {
    const shipped = bundle(language);
    const t = (key: string): string => shipped[key] ?? `MISSING ${key}`;
    for (const [name, labels] of MAPS) {
      for (const option of labels.options(t)) {
        expect(option.label, `${language} ${name} ${option.value}`).not.toMatch(/^MISSING /);
      }
    }
  });

  it('offers no rejection reason about the rating (FR-094)', () => {
    const t = (key: string): string => bundle('en')[key] ?? key;
    for (const option of rejectionReasonLabels.options(t)) expect(option.label).not.toMatch(/rating|star|negative|low/i);
  });
});
