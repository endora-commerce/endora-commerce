import { describe, expect, it } from 'vitest';
import {
  QUOTE_REQUEST_LINE_ITEMS_MAX,
  adminCreateQuoteRequestSchema,
  adminPatchQuoteRequestSchema,
  createQuoteRequestSchema,
  patchQuoteRequestSchema,
} from '@endora-commerce/contracts';
import {
  QUOTE_REQUEST_ADMIN_BODY_LIMIT,
  QUOTE_REQUEST_CUSTOM_FIELD_VALUES_ALLOWANCE,
  QUOTE_REQUEST_CUSTOMER_BODY_LIMIT,
} from './request-body-limits.js';
import { largestValidQuoteRequestBodies } from './request-body-limits.testing.js';

/**
 * Issue #943 — a quote request holds up to 1,000 lines, so its four write routes take a body larger
 * than the server's default 1 MiB. The limit is the largest valid body: every line present, every
 * free-text field at its schema maximum and written as `JSON.stringify` writes its longest
 * characters (a control character, six bytes for one counted unit). A body that size is valid and
 * fits; the limit is not far above it.
 */
const BYTES = (body: unknown): number => Buffer.byteLength(JSON.stringify(body), 'utf8');

describe('quote request body limits (issue #943)', () => {
  const bodies = largestValidQuoteRequestBodies();

  it.each([
    ['customer create', bodies.customerCreate, createQuoteRequestSchema],
    ['customer draft edit', bodies.customerPatch, patchQuoteRequestSchema],
    ['operator create', bodies.adminCreate, adminCreateQuoteRequestSchema],
    ['operator edit', bodies.adminPatch, adminPatchQuoteRequestSchema],
  ] as const)('the largest %s body is valid and carries every line', (_name, body, schema) => {
    const parsed = schema.safeParse(body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    expect((body as { items: unknown[] }).items).toHaveLength(QUOTE_REQUEST_LINE_ITEMS_MAX);
  });

  it('the customer limit fits the largest customer body, and not by much', () => {
    const largest = Math.max(BYTES(bodies.customerCreate), BYTES(bodies.customerPatch));
    expect(largest).toBeLessThanOrEqual(QUOTE_REQUEST_CUSTOMER_BODY_LIMIT);
    expect(largest).toBeGreaterThan(QUOTE_REQUEST_CUSTOMER_BODY_LIMIT * 0.99);
    expect(QUOTE_REQUEST_CUSTOMER_BODY_LIMIT).toBeGreaterThan(1024 * 1024);
  });

  it('the operator limit fits the largest operator body, custom-field values aside, and not by much', () => {
    const largest = Math.max(BYTES(bodies.adminCreate), BYTES(bodies.adminPatch));
    expect(largest + QUOTE_REQUEST_CUSTOM_FIELD_VALUES_ALLOWANCE).toBeLessThanOrEqual(QUOTE_REQUEST_ADMIN_BODY_LIMIT);
    expect(largest + QUOTE_REQUEST_CUSTOM_FIELD_VALUES_ALLOWANCE).toBeGreaterThan(QUOTE_REQUEST_ADMIN_BODY_LIMIT * 0.99);
  });
});
