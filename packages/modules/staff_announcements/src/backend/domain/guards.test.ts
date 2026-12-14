import { describe, expect, it } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import {
  assertAcknowledgeable,
  assertDraft,
  assertPublishable,
  assertPublished,
  assertVersion,
  publishCompleteness,
} from './guards.js';

const ROLE = '7d3f7a2e-0c55-4a3b-9b8c-1f2e3d4c5b6a';

function caught(fn: () => unknown): HttpError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    return error as HttpError;
  }
  throw new Error('expected a refusal');
}

describe('state-transition guards (data-model §1)', () => {
  it('lets a draft be updated, deleted or published, and refuses the others with NOT_DRAFT', () => {
    expect(() => assertDraft('draft')).not.toThrow();
    for (const status of ['published', 'withdrawn'] as const) {
      const error = caught(() => assertDraft(status));
      expect(error.statusCode).toBe(409);
      expect(error.code).toBe('STAFF_ANNOUNCEMENT_NOT_DRAFT');
    }
  });

  it('lets only a published announcement be withdrawn', () => {
    expect(() => assertPublished('published')).not.toThrow();
    for (const status of ['draft', 'withdrawn'] as const) {
      const error = caught(() => assertPublished(status));
      expect(error.statusCode).toBe(409);
      expect(error.code).toBe('STAFF_ANNOUNCEMENT_NOT_PUBLISHED');
    }
  });

  it('refuses a stale expectedVersion with VERSION_CONFLICT (R-14)', () => {
    expect(() => assertVersion(3, 3)).not.toThrow();
    const error = caught(() => assertVersion(2, 3));
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe('STAFF_ANNOUNCEMENT_VERSION_CONFLICT');
  });

  it('acknowledges only a published announcement that requires it', () => {
    expect(() =>
      assertAcknowledgeable({ status: 'published', requiresAcknowledgement: true }),
    ).not.toThrow();
    const withdrawn = caught(() =>
      assertAcknowledgeable({ status: 'withdrawn', requiresAcknowledgement: true }),
    );
    expect([withdrawn.statusCode, withdrawn.code]).toEqual([409, 'STAFF_ANNOUNCEMENT_WITHDRAWN']);
    const notRequired = caught(() =>
      assertAcknowledgeable({ status: 'published', requiresAcknowledgement: false }),
    );
    expect([notRequired.statusCode, notRequired.code]).toEqual([
      409,
      'STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED',
    ]);
  });
});

describe('publish completeness (FR-001, FR-002)', () => {
  const complete = {
    title: 'Hello',
    body: 'Body',
    audience: [{ kind: 'role' as const, refId: ROLE }],
  };

  it('accepts a complete draft whose roles still exist', () => {
    expect(publishCompleteness(complete, new Set([ROLE]))).toEqual({});
    expect(() => assertPublishable(complete, new Set([ROLE]))).not.toThrow();
    expect(
      publishCompleteness({ ...complete, audience: [{ kind: 'everyone' }] }, new Set()),
    ).toEqual({});
  });

  it('names every missing field with a reason token', () => {
    expect(publishCompleteness({ title: '  ', body: '', audience: [] }, new Set())).toEqual({
      title: 'required',
      body: 'required',
      audience: 'required',
    });
  });

  it('names a role that no longer exists', () => {
    expect(publishCompleteness(complete, new Set())).toEqual({ audience: 'role_missing' });
  });

  it('refuses an incomplete draft with INCOMPLETE and details.fields', () => {
    const error = caught(() => assertPublishable({ ...complete, body: '' }, new Set([ROLE])));
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe('STAFF_ANNOUNCEMENT_INCOMPLETE');
    expect(error.details).toEqual({ fields: { body: 'required' } });
  });
});
