/**
 * The allowlist of `quote-request-audit-state.ts` (issue #470, D-288;
 * `specs/conventions/audit-state.md` §6). What each Command records is held to it by
 * `quote-request-audit-sentinels.test.ts` (in memory) and
 * `backend/test/integration/quote_requests/audit-state-sentinels.test.ts` (against the
 * database); this file holds the list itself: every key a Quote Request Command records is
 * on it, no field that carries a request's value is, and a recorded `source` is a code.
 */
import { describe, expect, it } from 'vitest';
import { aggregateCommandSourceSchema } from '@endora-commerce/contracts';
import { QUOTE_REQUEST_AUDIT_KEYS } from './quote-request-audit-state.js';

/** Every top-level key a Quote Request Command records, Command by Command. */
const RECORDED_KEYS: Readonly<Record<string, readonly string[]>> = {
  'quote_request.create': ['status', 'itemCount', 'salesChannelId'],
  'quote_request.resubmit': ['status', 'itemCount', 'salesChannelId'],
  'quote_request.create_on_behalf': [
    'status',
    'itemCount',
    'salesChannelId',
    'groups',
    'separatorCount',
    'lineDescriptionCount',
    'sharedWithCustomer',
    'changedFields',
    'changedCustomFields',
  ],
  'quote_request.modify': ['currentRevisionNumber', 'status', 'groups', 'separatorCount', 'lineDescriptionCount'],
  'quote_request.approve': ['status'],
  'quote_request.cancel': ['status', 'hasReason'],
  // `specs/228-bulk-owner-reassignment/` — a reassignment adds the operation it was part of.
  'quote_request.assign': ['assignedAdminUserId', 'operationId'],
  'quote_request.custom_fields.update': ['changedCustomFields'],
  'quote_request.custom_fields.carry': ['changedCustomFields', 'customFieldCarry'],
  'quote_request.share': ['sharedWithCustomer', 'expiresAt', 'version'],
  // The payer (another record) by id, the version and the names of what changed; the quote's
  // own branch and contact are named, never recorded (§2).
  'quote_request.change_parties': ['payerOrganizationId', 'version', 'changedFields'],
  'quote_request.fill_parties': ['payerOrganizationId', 'version', 'changedFields'],
  'quote_request.patch_draft': ['currentRevisionNumber'],
  'quote_request.respond_to_revision': ['decision', 'status', 'revisionNumber'],
  'quote_request.convert_to_order': ['cartId', 'itemCount', 'quoteLineCount', 'consolidateLines'],
  'quote_request.prepare_customer_basket': ['cartId', 'itemCount', 'quoteLineCount', 'consolidateLines'],
  'quote_request.set_document_template': ['documentTemplateId'],
  'quote_request.send_document': ['templateId', 'language', 'recipientCount', 'failedRecipientCount'],
  'quote_request_policy.organization.set': ['priceProposalsAllowed'],
  'quote_request_policy.customer_account.set': ['override'],
  'quote_request.merge_reassign': ['mergeId', 'loserId', 'moved', 'ids'],
};

/** The value-carrying fields of a Quote Request and its rows, as their entities and bodies name them. */
const VALUE_FIELDS = [
  // The tenant anchor (§2): a move between tenants is `changedFields: ['organizationId']`.
  'organizationId',
  'customerAccountId',
  // Money and quantities.
  'agreedUnitPrice',
  'desiredUnitPrice',
  'referenceUnitPrice',
  'unitPrice',
  'quantity',
  'amount',
  'total',
  'subtotal',
  // The share validity in days is a value: it is named in `changedFields`, never recorded.
  'shareValidityDays',
  'expiresInDays',
  'validityDays',
  // Free text.
  'headerNote',
  'lineNote',
  'lineDescription',
  'note',
  'reason',
  'cancellationReason',
  'title',
  'name',
  'productName',
  'message',
  'fileName',
  'label',
  // Custom-field values (their keys go in `changedCustomFields`).
  'customFieldValues',
  // Personal data.
  'email',
  'recipients',
  'phone',
];

describe('quote_requests audit-log keys (#470)', () => {
  it('lists every key a Quote Request Command records', () => {
    const recorded = [...new Set(Object.values(RECORDED_KEYS).flat())].sort();
    expect(recorded.filter((key) => !QUOTE_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('lists no field that carries a request’s value', () => {
    expect(VALUE_FIELDS.filter((key) => QUOTE_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('no Command records the quote’s own Organization or customer account (§2)', () => {
    const anchors = ['organizationId', 'customerAccountId'];
    expect(Object.entries(RECORDED_KEYS).filter(([, keys]) => keys.some((key) => anchors.includes(key)))).toEqual([]);
    for (const key of anchors) expect(QUOTE_REQUEST_AUDIT_KEYS.has(key), key).toBe(false);
  });

  it('records the payer by id only for the party writes', () => {
    const writers = Object.entries(RECORDED_KEYS)
      .filter(([, keys]) => keys.includes('payerOrganizationId'))
      .map(([action]) => action)
      .sort();
    expect(writers).toEqual(['quote_request.change_parties', 'quote_request.fill_parties']);
  });

  it('records no `source`: a caller’s code is the entry’s own `callerSource` (issue #2672)', () => {
    expect(Object.entries(RECORDED_KEYS).filter(([, keys]) => keys.includes('source'))).toEqual([]);
    expect(QUOTE_REQUEST_AUDIT_KEYS.has('source')).toBe(false);
  });

  it('takes a caller’s code as a lowercase code, never free text', () => {
    // The integrations and hook modules that name themselves today.
    for (const code of ['erp', 'crm', 'quote_requests', 'integration.sap', 'pim-sync']) {
      expect(aggregateCommandSourceSchema.safeParse(code).success, code).toBe(true);
    }
    for (const text of ['S470 Free text', 'ERP', 'erp sync', 's470@example.test', '', 'a'.repeat(65), '1erp']) {
      expect(aggregateCommandSourceSchema.safeParse(text).success, text).toBe(false);
    }
  });
});
