import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Issue #943 — the body limits of the quote request writes that carry lines:
 * `POST` and `PATCH /api/v1/quote-requests[/:id]` (the customer's) and
 * `POST` and `PATCH /api/v1/admin/quote-requests[/:id]` (the operator's). A quote request holds up
 * to 1,000 lines, and the server's default of 1 MiB is too small for one with notes. Every other
 * route keeps the default.
 *
 * The limits are set numbers (ruled on issue #943), not the largest body the schemas would
 * allow, which is several times larger and never written by a person: an ordinary 1,000-line
 * request with 200-character notes is about 0.31 MiB
 * (`request-body-limits.test.ts`). A body past the limit is refused
 * `413 QUOTE_REQUEST_TOO_LARGE` by {@link quoteRequestBodyTooLarge}.
 */

/** The customer's create and draft edit: 4 MiB. */
export const QUOTE_REQUEST_CUSTOMER_BODY_LIMIT = 4 * 1024 * 1024;

/** The operator's create and edit: 8 MiB. */
export const QUOTE_REQUEST_ADMIN_BODY_LIMIT = 8 * 1024 * 1024;

/**
 * The route error handler of the four writes above: Fastify's own refusal of a body over the
 * route's `bodyLimit` (`FST_ERR_CTP_BODY_TOO_LARGE`, raised before any hook runs) becomes
 * `413 QUOTE_REQUEST_TOO_LARGE`, whose sentence says what the user can do. The platform's envelope
 * answers it otherwise as `413 VALIDATION_FAILED` with Fastify's English text.
 *
 * Thrown, never sent: a route error handler that throws hands the error to the server's own
 * handler, which writes the envelope and translates its sentence through this module's bundle.
 * Every other error goes on to it unchanged.
 */
export function quoteRequestBodyTooLarge(error: unknown): never {
  if ((error as { code?: unknown } | null)?.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    throw new HttpError(
      413,
      ERROR_CODES.QUOTE_REQUEST_TOO_LARGE,
      'This quote request is too large to send. Shorten the notes, or split it into several quote requests.',
    );
  }
  throw error;
}
