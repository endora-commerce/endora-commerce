import { describe, expect, it } from 'vitest';
import { PRODUCT_REVIEW_MODERATION_MODES, type ProductReviewModerationMode } from '@endora-commerce/contracts';
import { containsBlockedTerm, containsUrl, decideInitialStatus, isHeldForModeration } from './moderation-rules.js';

/**
 * `specs/215-product-reviews/` T037 — what holds a review for an operator, and the initial status
 * (FR-005, FR-017, FR-094, SC-010; research R-6; data-model §1's transition table).
 */
describe('blocked terms (research R-6)', () => {
  it('match a whole word, whatever its case and diacritics', () => {
    expect(containsBlockedTerm(['To jest Głupi produkt'], ['glupi'])).toBe(true);
    expect(containsBlockedTerm(['to jest glupi produkt'], ['Głupi'])).toBe(true);
    expect(containsBlockedTerm(['ŻÓŁTY'], ['zolty'])).toBe(true);
    expect(containsBlockedTerm(['Crème brûlée'], ['creme'])).toBe(true);
    expect(containsBlockedTerm(['SCAM!'], ['scam'])).toBe(true);
  });

  it('do not match inside another word', () => {
    expect(containsBlockedTerm(['glupiutki'], ['glupi'])).toBe(false);
    expect(containsBlockedTerm(['scampi'], ['scam'])).toBe(false);
  });

  it('match a phrase as consecutive words', () => {
    expect(containsBlockedTerm(['this is a total  rip-off, really'], ['rip off'])).toBe(true);
    expect(containsBlockedTerm(['rip the box off'], ['rip off'])).toBe(false);
  });

  it('look at every text given, and ignore empty texts and empty terms', () => {
    expect(containsBlockedTerm([null, 'fine', 'a SCAM'], ['scam'])).toBe(true);
    expect(containsBlockedTerm([null, ''], ['scam'])).toBe(false);
    expect(containsBlockedTerm(['anything'], ['', '   '])).toBe(false);
    expect(containsBlockedTerm(['anything'], [])).toBe(false);
  });
});

describe('a URL (research R-6)', () => {
  it.each(['see http://example.test', 'see HTTPS://example.test/x', 'www.example.test', 'WWW.example.test'])(
    'is found in %s',
    (text) => {
      expect(containsUrl(text)).toBe(true);
    },
  );

  it.each(['no link here', 'example dot test', 'httpd is a server'])('is not found in %s', (text) => {
    expect(containsUrl(text)).toBe(false);
  });

  it('holds a review whose title, body or display name has a URL or a blocked term', () => {
    const blocked = ['scam'];
    expect(isHeldForModeration({ title: 'ok', body: 'ok', displayName: 'Ada' }, blocked)).toBe(false);
    expect(isHeldForModeration({ title: 'www.x.test', body: null, displayName: 'Ada' }, blocked)).toBe(true);
    expect(isHeldForModeration({ title: null, body: 'http://x', displayName: 'Ada' }, blocked)).toBe(true);
    expect(isHeldForModeration({ title: null, body: null, displayName: 'Scam Bot' }, blocked)).toBe(true);
    expect(isHeldForModeration({ title: null, body: 'a scam', displayName: null }, blocked)).toBe(true);
  });
});

describe('decideInitialStatus (data-model §1, FR-017)', () => {
  it.each<[ProductReviewModerationMode, boolean, boolean, 'pending' | 'approved']>([
    ['manual', false, false, 'pending'],
    ['manual', true, false, 'pending'],
    ['manual', true, true, 'pending'],
    ['auto_approve_verified', true, false, 'approved'],
    ['auto_approve_verified', false, false, 'pending'],
    ['auto_approve_verified', true, true, 'pending'],
    ['auto_approve_all', false, false, 'approved'],
    ['auto_approve_all', true, false, 'approved'],
    ['auto_approve_all', false, true, 'pending'],
  ])('%s, verified %s, held %s → %s', (mode, verified, held, expected) => {
    expect(decideInitialStatus({ mode, verified, held })).toBe(expected);
  });

  it('never rejects: nothing is rejected automatically', () => {
    for (const mode of PRODUCT_REVIEW_MODERATION_MODES) {
      for (const verified of [true, false]) {
        for (const held of [true, false]) {
          expect(decideInitialStatus({ mode, verified, held })).not.toBe('rejected');
        }
      }
    }
  });

  it('takes no rating (FR-094)', () => {
    // @ts-expect-error — the input type has no `rating`: no decision may look at it.
    decideInitialStatus({ mode: 'auto_approve_all', verified: true, held: false, rating: 1 });
  });

  /**
   * SC-010 — over the whole input space, the answer for a given mode × verified × held is one
   * answer, whatever the rating of the review it is decided for.
   */
  it('answers the same for every rating, in every combination', () => {
    for (const mode of PRODUCT_REVIEW_MODERATION_MODES) {
      for (const verified of [true, false]) {
        for (const held of [true, false]) {
          const answers = new Set(
            [1, 2, 3, 4, 5].map((rating) => {
              const review = { mode, verified, held, rating };
              const { rating: _ignored, ...input } = review;
              return decideInitialStatus(input);
            }),
          );
          expect(answers.size, `${mode}/${verified}/${held}`).toBe(1);
        }
      }
    }
  });
});
