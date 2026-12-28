import {
  BASE_QUOTE_ON_SHARE_VALUES,
  LINE_GROUP_LIMITS,
  LINE_QUANTITY_MAX,
  QUOTE_LINE_DESCRIPTION_MAX,
  QUOTE_PACKAGING_UNIT_NAME_MAX,
  QUOTE_REQUEST_LINE_ITEMS_MAX,
  QUOTE_REQUEST_NOTE_MAX,
  QUOTE_SEPARATORS_MAX,
  QUOTE_VALIDITY_DAYS_MAX,
  SEPARATOR_TITLE_MAX,
} from '@endora-commerce/contracts';

/**
 * Issue #943 — the largest valid body of each quote request write route, for the tests that hold
 * `./request-body-limits.ts` to it. Not used by the module itself.
 *
 * Every line is present, every optional field is set, and every free-text field is at its schema
 * maximum, filled with a control character, which `JSON.stringify` writes as a six-byte escape.
 * Ids are distinct where the schema asks them to be. The bodies are valid against the request
 * schemas; the products they name do not exist.
 */

/** Free text of `max` counted units, written six bytes per unit by `JSON.stringify`. */
const text = (max: number): string => '\u0001'.repeat(max);

const uuid = (namespace: number, n: number): string =>
  `00000000-0000-4${String(namespace).padStart(3, '0')}-8000-${String(n).padStart(12, '0')}`;

/** A group key at its longest (`lineGroupKeySchema`, 64 characters), distinct per `n`. */
const groupKey = (n: number): string => `g${String(n).padStart(63, '0')}`;

/** A unit price with four decimal places and ten integer digits. */
const UNIT_PRICE = 1234567890.1234;
const LONGEST_ON_SHARE = [...BASE_QUOTE_ON_SHARE_VALUES].sort((a, b) => b.length - a.length)[0]!;

export interface LargestQuoteRequestBodies {
  customerCreate: Record<string, unknown>;
  customerPatch: Record<string, unknown>;
  adminCreate: Record<string, unknown>;
  adminPatch: Record<string, unknown>;
}

export function largestValidQuoteRequestBodies(): LargestQuoteRequestBodies {
  const lines = QUOTE_REQUEST_LINE_ITEMS_MAX;
  const customerItems = Array.from({ length: lines }, (_, i) => ({
    productId: uuid(1, i),
    variantId: uuid(2, i),
    quantity: LINE_QUANTITY_MAX,
    desiredUnitPrice: UNIT_PRICE,
    lineNote: text(QUOTE_REQUEST_NOTE_MAX),
    packagingUnitName: text(QUOTE_PACKAGING_UNIT_NAME_MAX),
    packagingUnitBaseQuantity: Number.MAX_SAFE_INTEGER,
    packagingUnitId: uuid(3, i),
  }));
  const groups = Array.from({ length: LINE_GROUP_LIMITS.maxGroups }, (_, i) => ({
    key: groupKey(i),
    name: text(LINE_GROUP_LIMITS.maxNameLength),
  }));
  const separators = Array.from({ length: QUOTE_SEPARATORS_MAX }, (_, i) => ({
    id: uuid(4, i),
    title: text(SEPARATOR_TITLE_MAX),
    groupKey: groupKey(i % LINE_GROUP_LIMITS.maxGroups),
    lineIndex: Number.MAX_SAFE_INTEGER,
  }));
  const operatorLine = (i: number) => ({
    productId: uuid(1, i),
    variantId: uuid(2, i),
    quantity: LINE_QUANTITY_MAX,
    agreedUnitPrice: UNIT_PRICE,
    lineNote: text(QUOTE_REQUEST_NOTE_MAX),
    lineDescription: text(QUOTE_LINE_DESCRIPTION_MAX),
    groupKey: groupKey(i % LINE_GROUP_LIMITS.maxGroups),
  });
  return {
    customerCreate: { headerNote: text(QUOTE_REQUEST_NOTE_MAX), items: customerItems },
    customerPatch: { headerNote: text(QUOTE_REQUEST_NOTE_MAX), items: customerItems },
    adminCreate: {
      organizationId: uuid(5, 1),
      customerAccountId: uuid(5, 2),
      payerOrganizationId: uuid(5, 3),
      headerNote: text(QUOTE_REQUEST_NOTE_MAX),
      groups,
      items: Array.from({ length: lines }, (_, i) => ({ ...operatorLine(i), baseLineId: uuid(6, i) })),
      separators,
      expiresInDays: QUOTE_VALIDITY_DAYS_MAX,
      salesChannelId: uuid(5, 4),
      origin: { type: 'o'.repeat(64), id: uuid(5, 5) },
      customFieldValues: {},
      baseQuoteRequestId: uuid(5, 6),
      baseQuoteOnShare: LONGEST_ON_SHARE,
    },
    adminPatch: {
      headerNote: text(QUOTE_REQUEST_NOTE_MAX),
      groups: groups.map((group, i) => ({ ...group, id: uuid(7, i) })),
      items: Array.from({ length: lines }, (_, i) => ({ id: uuid(8, i), ...operatorLine(i), splitFromId: uuid(9, i) })),
      separators,
      expiresInDays: QUOTE_VALIDITY_DAYS_MAX,
      customFieldValues: {},
    },
  };
}
