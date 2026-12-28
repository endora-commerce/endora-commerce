import { QUOTE_REQUEST_LINE_ITEMS_MAX } from '@endora-commerce/contracts';

/**
 * Issue #943 — an ordinary quote request of 1,000 lines, for the tests that hold
 * `./request-body-limits.ts` to it. Not used by the module itself.
 *
 * Every line carries a note of {@link ORDINARY_NOTE_LENGTH} characters with Polish letters in it
 * (two bytes each in UTF-8), a quantity and a price; the request carries a header note of the same
 * length and, on the operator's side, the custom-field values the caller passes. That is a long
 * quote as people write one — what the body limits must take with room to spare — not the largest
 * body the schemas would allow.
 */

/** About as long as a line note people write: 200 characters. */
export const ORDINARY_NOTE_LENGTH = 200;

/**
 * A note as a Polish buyer writes one, by language: the Polish letters are what the size is about
 * (two bytes each in UTF-8), and the map says in which language the text is.
 */
const NOTE_TEXT = {
  pl:
    'Proszę o dostawę w paczkach po 10 sztuk, termin realizacji do końca miesiąca. ' +
    'Uwagi dotyczące opakowania i etykiet są w załączniku; zażółć gęślą jaźń. ' +
    'Faktura na oddział w Łodzi, odbiór własny możliwy w środę lub piątek.',
} as const;

/** A note of exactly {@link ORDINARY_NOTE_LENGTH} characters, numbered so no two are equal. */
export function ordinaryNote(n: number): string {
  const text = `${n + 1}: ${NOTE_TEXT.pl} ${NOTE_TEXT.pl}`;
  return text.slice(0, ORDINARY_NOTE_LENGTH);
}

export interface OrdinaryQuoteRequestParties {
  /** The product every line names: one product may be on several lines. */
  productId: string;
  organizationId: string;
  customerAccountId: string;
  /** The operator's custom-field values, by key; the definitions are the caller's. */
  customFieldValues: Record<string, unknown>;
}

export interface OrdinaryQuoteRequestBodies {
  /** `POST /api/v1/quote-requests` (and the draft edit, which takes the same members). */
  customer: { headerNote: string; items: Array<Record<string, unknown>> };
  /** `POST /api/v1/admin/quote-requests`. */
  operator: Record<string, unknown> & { items: Array<Record<string, unknown>> };
}

export function ordinaryQuoteRequestBodies(parties: OrdinaryQuoteRequestParties): OrdinaryQuoteRequestBodies {
  const lines = Array.from({ length: QUOTE_REQUEST_LINE_ITEMS_MAX }, (_, i) => i);
  return {
    customer: {
      headerNote: ordinaryNote(-1),
      items: lines.map((i) => ({
        productId: parties.productId,
        quantity: (i % 50) + 1,
        desiredUnitPrice: 12.5 + (i % 7),
        lineNote: ordinaryNote(i),
      })),
    },
    operator: {
      organizationId: parties.organizationId,
      customerAccountId: parties.customerAccountId,
      headerNote: ordinaryNote(-1),
      customFieldValues: parties.customFieldValues,
      items: lines.map((i) => ({
        productId: parties.productId,
        quantity: (i % 50) + 1,
        agreedUnitPrice: 11.25 + (i % 7),
        lineNote: ordinaryNote(i),
      })),
    },
  };
}

/** The bytes `JSON.stringify` writes for `body`, as the request carries it. */
export function bodyBytes(body: unknown): number {
  return Buffer.byteLength(JSON.stringify(body), 'utf8');
}
