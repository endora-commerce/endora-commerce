import { describe, expect, it } from 'vitest';
import { rfqStatusSchema } from '@endora-commerce/contracts';
import { defaultBaseQuoteOnShare, storedBaseQuoteOnShare } from './base-quote-choice.js';

/**
 * `specs/213-quote-base-document/` T016 (FR-052, research R-11) — the preselected choice for the
 * base quote is decided here and nowhere else: close an open base, offer nothing for a closed one.
 */
describe('defaultBaseQuoteOnShare', () => {
  it('closes an open base: Created from admin, Pending and Approved', () => {
    for (const status of ['Created from admin', 'Pending', 'Approved'] as const) {
      expect(defaultBaseQuoteOnShare(status)).toBe('close');
    }
  });

  it('offers no choice for a closed base, Superseded included', () => {
    for (const status of ['Completed', 'Canceled', 'Expired', 'Superseded'] as const) {
      expect(defaultBaseQuoteOnShare(status)).toBeNull();
    }
  });

  it('answers every status of the published set', () => {
    for (const status of rfqStatusSchema.options) expect(['close', null]).toContain(defaultBaseQuoteOnShare(status));
  });
});

describe('storedBaseQuoteOnShare — what the create stores', () => {
  it('the default when nothing was sent, the sent choice for an open base', () => {
    expect(storedBaseQuoteOnShare('Pending', undefined)).toBe('close');
    expect(storedBaseQuoteOnShare('Approved', 'keep_open')).toBe('keep_open');
  });

  it('null for a closed base, whatever was sent', () => {
    expect(storedBaseQuoteOnShare('Expired', 'close')).toBeNull();
    expect(storedBaseQuoteOnShare('Superseded', undefined)).toBeNull();
  });
});
