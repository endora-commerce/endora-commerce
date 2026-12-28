import {
  BASE_QUOTE_ON_SHARE_VALUES,
  LINE_GROUP_LIMITS,
  QUOTE_LINE_DESCRIPTION_MAX,
  QUOTE_PACKAGING_UNIT_NAME_MAX,
  QUOTE_REQUEST_LINE_ITEMS_MAX,
  QUOTE_REQUEST_NOTE_MAX,
  QUOTE_SEPARATORS_MAX,
  SEPARATOR_TITLE_MAX,
} from '@endora-commerce/contracts';

/**
 * Issue #943 — the body limits of the four quote request writes that carry lines:
 * `POST` and `PATCH /api/v1/quote-requests[/:id]` (the customer's) and
 * `POST` and `PATCH /api/v1/admin/quote-requests[/:id]` (the operator's). A quote request holds up
 * to {@link QUOTE_REQUEST_LINE_ITEMS_MAX} lines, and the server's default of 1 MiB refused a
 * valid request far below that with `413`. Every other route keeps the default.
 *
 * Each limit is the largest valid body, computed from the request schema's caps:
 *
 * - **Free text** at its maximum length. `z.string().max(n)` counts UTF-16 units, and the most
 *   bytes `JSON.stringify` writes for one unit is six: a control character, or half of a
 *   surrogate pair standing alone, written as a `\uXXXX` escape. (A character outside the Basic
 *   Multilingual Plane is four bytes of UTF-8 but two units, so two bytes per unit; any other
 *   character is at most three.) So `2 + 6n` bytes, with its quotes.
 * - **An id**: 36 characters and its quotes, 38. **A group key**: at most 64 characters, 66.
 * - **A number**: 24 bytes, the longest `JSON.stringify` writes for a finite number.
 * - Every optional member present, with its name, quotes, colon and separating comma.
 *
 * Not counted, because no schema cap bounds them: whitespace between tokens, whitespace around a
 * trimmed string (the schema trims before it measures), and unknown keys the customer schema
 * strips. The operator's `customFieldValues` is an open record, validated against the
 * administrator's field definitions inside the command; it gets an allowance of the default
 * limit, 1 MiB, which is what it could carry before.
 */

const FREE_TEXT_BYTES_PER_UNIT = 6;
const text = (max: number): number => 2 + FREE_TEXT_BYTES_PER_UNIT * max;
const ID = 38;
const GROUP_KEY = 2 + 64;
const NUMBER = 24;
const ON_SHARE = 2 + Math.max(...BASE_QUOTE_ON_SHARE_VALUES.map((value) => value.length));
/** `OriginReferenceSchema.type`: at most 64 characters. */
const ORIGIN_TYPE = 2 + 64;
/** An empty `{}`: the custom-field values are counted by {@link QUOTE_REQUEST_CUSTOM_FIELD_VALUES_ALLOWANCE}. */
const EMPTY_RECORD = 2;

/** `"name":value` */
const member = (name: string, value: number): number => name.length + 3 + value;
/** `{a,b,…}` */
const object = (...members: number[]): number => 2 + members.reduce((sum, bytes) => sum + bytes, 0) + members.length - 1;
/** `[a,b,…]` of `count` elements of `element` bytes. */
const array = (count: number, element: number): number => 2 + count * element + Math.max(count - 1, 0);

// --- The customer's create and draft edit -------------------------------------------------------

/**
 * 13,290 bytes: productId 50, variantId 50, quantity 35, desiredUnitPrice 43,
 * lineNote 12,013 (11 + 2 + 6 × 2,000), packagingUnitName 982 (20 + 2 + 6 × 160),
 * packagingUnitBaseQuantity 52, packagingUnitId 56, braces 2 and commas 7.
 */
const CUSTOMER_LINE = object(
  member('productId', ID),
  member('variantId', ID),
  member('quantity', NUMBER),
  member('desiredUnitPrice', NUMBER),
  member('lineNote', text(QUOTE_REQUEST_NOTE_MAX)),
  member('packagingUnitName', text(QUOTE_PACKAGING_UNIT_NAME_MAX)),
  member('packagingUnitBaseQuantity', NUMBER),
  member('packagingUnitId', ID),
);

/**
 * 13,303,027 bytes (12.7 MiB): headerNote 12,015, then items, 1,000 × 13,290 + 999 commas + 2
 * brackets + 8 for its name, braces 2 and one comma. The create and the draft edit carry the same
 * members.
 */
export const QUOTE_REQUEST_CUSTOMER_BODY_LIMIT = object(
  member('headerNote', text(QUOTE_REQUEST_NOTE_MAX)),
  member('items', array(QUOTE_REQUEST_LINE_ITEMS_MAX, CUSTOMER_LINE)),
);

// --- The operator's create and edit -------------------------------------------------------------

/**
 * The members an operator's line has on both writes: 24,295 bytes — productId 50, variantId 50,
 * quantity 35, agreedUnitPrice 42, lineNote 12,013, lineDescription 12,020 (15 + 3 + 2 + 6 × 2,000),
 * groupKey 77, braces 2 and commas 6.
 */
const operatorLine = (...more: number[]): number =>
  object(
    member('productId', ID),
    member('variantId', ID),
    member('quantity', NUMBER),
    member('agreedUnitPrice', NUMBER),
    member('lineNote', text(QUOTE_REQUEST_NOTE_MAX)),
    member('lineDescription', text(QUOTE_LINE_DESCRIPTION_MAX)),
    member('groupKey', GROUP_KEY),
    ...more,
  );

const SEPARATOR = object(
  member('id', ID),
  member('title', text(SEPARATOR_TITLE_MAX)),
  member('groupKey', GROUP_KEY),
  member('lineIndex', NUMBER),
);
const SEPARATORS = member('separators', array(QUOTE_SEPARATORS_MAX, SEPARATOR));
const newGroup = (...more: number[]): number =>
  object(member('key', GROUP_KEY), member('name', text(LINE_GROUP_LIMITS.maxNameLength)), ...more);

/**
 * The operator's create: 24,490,019 bytes. Its line adds baseLineId, 24,347 bytes; the 1,000 lines
 * are 24,347,999 with their commas; 50 groups, 100 separators (891 bytes each) and the header
 * members are the rest.
 */
const ADMIN_CREATE = object(
  member('organizationId', ID),
  member('customerAccountId', ID),
  member('payerOrganizationId', ID),
  member('headerNote', text(QUOTE_REQUEST_NOTE_MAX)),
  member('groups', array(LINE_GROUP_LIMITS.maxGroups, newGroup())),
  member('items', array(QUOTE_REQUEST_LINE_ITEMS_MAX, operatorLine(member('baseLineId', ID)))),
  SEPARATORS,
  member('expiresInDays', NUMBER),
  member('salesChannelId', ID),
  member('origin', object(member('type', ORIGIN_TYPE), member('id', ID))),
  member('customFieldValues', EMPTY_RECORD),
  member('baseQuoteRequestId', ID),
  member('baseQuoteOnShare', ON_SHARE),
);

/**
 * The operator's edit: 24,536,767 bytes, the larger of the two. A line carries its `id` and
 * `splitFromId` (24,392 bytes), a group its `id`.
 */
const ADMIN_PATCH = object(
  member('headerNote', text(QUOTE_REQUEST_NOTE_MAX)),
  member('groups', array(LINE_GROUP_LIMITS.maxGroups, newGroup(member('id', ID)))),
  member('items', array(QUOTE_REQUEST_LINE_ITEMS_MAX, operatorLine(member('id', ID), member('splitFromId', ID)))),
  SEPARATORS,
  member('expiresInDays', NUMBER),
  member('customFieldValues', EMPTY_RECORD),
);

/** What the operator's `customFieldValues` may carry: the default body limit, 1 MiB. */
export const QUOTE_REQUEST_CUSTOM_FIELD_VALUES_ALLOWANCE = 1024 * 1024;

/** The larger of the two operator writes plus the custom-field allowance: 24,536,767 + 1,048,576 = 25,585,343 bytes (24.4 MiB). */
export const QUOTE_REQUEST_ADMIN_BODY_LIMIT = Math.max(ADMIN_CREATE, ADMIN_PATCH) + QUOTE_REQUEST_CUSTOM_FIELD_VALUES_ALLOWANCE;
