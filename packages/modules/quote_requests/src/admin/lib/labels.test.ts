import { describe, expect, it } from 'vitest';
import {
  adminQuoteRequestListQuerySchema,
  quoteRequestContactEligibilitySchema,
  quoteRequestContactRoleSchema,
  quoteRequestContactStatusSchema,
  quoteRequestHistoryPartyChangeSchema,
  quoteRequestPartyPayerKindSchema,
  rfqStatusSchema,
} from '@endora-commerce/contracts';
import {
  contactEligibilityLabels,
  contactRoleLabels,
  contactStatusLabels,
  currentContactNeutralLabels,
  currentContactNoteLabels,
  historyPartyLabels,
  payerKindLabels,
  rfqSharingLabels,
  rfqStatusLabels,
} from './labels.js';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * Issues #1434, #1476 — the quote request status map. That every key is in
 * both shipped `core` bundles is held by
 * `admin/test/modules/quote_requests/rfq-status-labels.test.tsx`.
 */
const echo = (key: string): string => key;

describe('quote request status labels', () => {
  it('declares every published status, in the order of the schema', () => {
    expect(rfqStatusLabels.values).toEqual(rfqStatusSchema.options);
  });

  it('maps each status to its rfq.status key', () => {
    expect(rfqStatusLabels.label(echo, 'Created from admin')).toBe('rfq.status.createdFromAdmin');
    expect(rfqStatusLabels.label(echo, 'Pending')).toBe('rfq.status.pending');
  });
});

describe('quote request sharing labels (specs/192-quote-request-draft-share/, FR-009)', () => {
  it('declares every value the list query accepts', () => {
    expect(rfqSharingLabels.values).toEqual(adminQuoteRequestListQuerySchema.shape.sharing.unwrap().options);
  });

  it('names each value in both shipped bundles of the module', () => {
    for (const value of rfqSharingLabels.values) {
      const key = rfqSharingLabels.label(echo, value);
      expect((en as Record<string, string>)[key]).toBeTruthy();
      expect((pl as Record<string, string>)[key]).toBeTruthy();
    }
  });
});

/**
 * `specs/196-quote-request-parties/` checkpoint B CR-4 — the parties vocabularies are declared
 * once, typed over the contract unions: a new value is a type error until it has a label, and each
 * label is in both shipped bundles.
 */
describe.each([
  ['contact eligibility', contactEligibilityLabels, quoteRequestContactEligibilitySchema.options],
  ['contact status', contactStatusLabels, quoteRequestContactStatusSchema.options],
  ['contact role', contactRoleLabels, quoteRequestContactRoleSchema.options],
  ['payer kind', payerKindLabels, quoteRequestPartyPayerKindSchema.options],
  ['history party', historyPartyLabels, quoteRequestHistoryPartyChangeSchema.shape.party.options],
  ['current contact note', currentContactNoteLabels, quoteRequestContactStatusSchema.options],
  ['current contact neutral note', currentContactNeutralLabels, quoteRequestContactStatusSchema.options],
] as const)('quote request %s labels (196)', (_name, labels, options) => {
  it('declares every value of the contract union', () => {
    expect([...labels.values].sort()).toEqual([...options].sort());
  });

  it('names each value in both shipped bundles of the module', () => {
    for (const value of labels.values) {
      const key = labels.label(echo, value);
      expect((en as Record<string, string>)[key]).toBeTruthy();
      expect((pl as Record<string, string>)[key]).toBeTruthy();
    }
  });
});
