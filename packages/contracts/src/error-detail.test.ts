import { describe, expect, it } from 'vitest';
import { errorDetailSchema, errorEnvelopeSchema } from './errors.js';

/**
 * Spec 202 (TM-15) — a refusal may name only the place of an offending line: a path-only detail
 * (`{ path: 'items.<i>' }`) is a valid entry of the envelope's array arm, so the raise site needs
 * no cast to leave a second channel (`issue`) out.
 */
describe('errorDetailSchema', () => {
  it('accepts a path-only entry', () => {
    expect(errorDetailSchema.safeParse({ path: 'items.0' }).success).toBe(true);
  });

  it('still accepts a path with an issue, and still requires the path', () => {
    expect(errorDetailSchema.safeParse({ path: 'items.0', issue: 'Required' }).success).toBe(true);
    expect(errorDetailSchema.safeParse({ issue: 'Required' }).success).toBe(false);
  });

  it('an envelope whose details are path-only entries parses as the array arm', () => {
    const parsed = errorEnvelopeSchema.parse({
      error: { code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', message: 'x', details: [{ path: 'items.0' }, { path: 'items.2' }] },
    });
    expect(parsed.error.details).toEqual([{ path: 'items.0' }, { path: 'items.2' }]);
  });
});
