import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  QUOTE_REQUEST_LINE_ITEMS_MAX,
  adminCreateQuoteRequestSchema,
  createQuoteRequestSchema,
  patchQuoteRequestSchema,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  QUOTE_REQUEST_ADMIN_BODY_LIMIT,
  QUOTE_REQUEST_CUSTOMER_BODY_LIMIT,
  quoteRequestBodyTooLarge,
} from './request-body-limits.js';
import { ORDINARY_NOTE_LENGTH, bodyBytes, ordinaryNote, ordinaryQuoteRequestBodies } from './request-body-limits.testing.js';

/**
 * Issue #943 — a quote request holds up to 1,000 lines, so the routes that carry its lines take a
 * body larger than the server's default 1 MiB: 4 MiB the buyer's, 8 MiB the operator's (the
 * coordinator's ruling; the earlier "the largest valid body is never refused" rule was withdrawn).
 * A body past that is refused `413 QUOTE_REQUEST_TOO_LARGE`, a sentence that says what to do.
 */
const MiB = 1024 * 1024;

const bodies = ordinaryQuoteRequestBodies({
  productId: '00000000-0000-4000-8000-000000000101',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  customerAccountId: '00000000-0000-4000-8000-0000000000c1',
  customFieldValues: { cf_project_abcdef: 'Budowa hali magazynowej — etap II', cf_budget_abcdef: 250000 },
});

describe('quote request body limits (issue #943)', () => {
  it('are 4 MiB on the buyer\'s routes and 8 MiB on the operator\'s', () => {
    expect(QUOTE_REQUEST_CUSTOMER_BODY_LIMIT).toBe(4 * MiB);
    expect(QUOTE_REQUEST_ADMIN_BODY_LIMIT).toBe(8 * MiB);
  });

  it('an ordinary note is 200 characters with Polish letters in it', () => {
    const note = ordinaryNote(0);
    expect(note).toHaveLength(ORDINARY_NOTE_LENGTH);
    expect(Buffer.byteLength(note, 'utf8')).toBeGreaterThan(ORDINARY_NOTE_LENGTH);
    expect(note).toMatch(/[ąćęłńóśźż]/);
  });

  it.each([
    ['customer create', bodies.customer, createQuoteRequestSchema],
    ['customer draft edit', bodies.customer, patchQuoteRequestSchema],
    ['operator create', bodies.operator, adminCreateQuoteRequestSchema],
  ] as const)('the ordinary 1,000-line %s body is valid', (_name, body, schema) => {
    const parsed = schema.safeParse(body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    expect(body.items).toHaveLength(QUOTE_REQUEST_LINE_ITEMS_MAX);
  });

  it('the ordinary 1,000-line bodies are far below their limits', () => {
    // Recorded for the pull request: 325,167 bytes (0.31 MiB, 7.8 % of 4 MiB) the buyer's,
    // 325,388 bytes (0.31 MiB, 3.9 % of 8 MiB) the operator's with two custom-field values.
    expect(bodyBytes(bodies.customer)).toBe(325_167);
    expect(bodyBytes(bodies.operator)).toBe(325_388);
    expect(bodyBytes(bodies.customer)).toBeLessThan(QUOTE_REQUEST_CUSTOMER_BODY_LIMIT / 10);
    expect(bodyBytes(bodies.operator)).toBeLessThan(QUOTE_REQUEST_ADMIN_BODY_LIMIT / 10);
  });
});

describe('quoteRequestBodyTooLarge — the route error handler (issue #943)', () => {
  const bodyTooLarge = Object.assign(new Error('Request body is too large'), {
    code: 'FST_ERR_CTP_BODY_TOO_LARGE',
    statusCode: 413,
  });

  it('turns Fastify\'s body-too-large refusal into 413 QUOTE_REQUEST_TOO_LARGE', () => {
    let thrown: unknown;
    try {
      quoteRequestBodyTooLarge(bodyTooLarge);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HttpError);
    expect(thrown).toMatchObject({ statusCode: 413, code: ERROR_CODES.QUOTE_REQUEST_TOO_LARGE });
    expect((thrown as HttpError).message).toMatch(/shorten the notes|split/i);
  });

  it('hands every other error on unchanged', () => {
    const other = Object.assign(new Error('Body cannot be empty'), { code: 'FST_ERR_CTP_EMPTY_JSON_BODY', statusCode: 400 });
    expect(() => quoteRequestBodyTooLarge(other)).toThrow(other);
    const plain = new Error('boom');
    expect(() => quoteRequestBodyTooLarge(plain)).toThrow(plain);
  });
});
