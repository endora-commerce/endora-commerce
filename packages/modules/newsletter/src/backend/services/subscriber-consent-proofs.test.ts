import { describe, expect, it } from 'vitest';
import type { InlineRichText } from '@endora-commerce/contracts';
import { erasureNoticeDue, toConsentProofRecords } from './subscriber-consent-proofs.js';

/**
 * Issue #3755 — what a deleted subscriber's consents hand to the proof archive, and when the address is told.
 * The archive's own rules (the id, the period, the encryption) are `customer_accounts`'; this is the mapping.
 */
const rich = (text: string): InlineRichText => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'S3755 ' }, { type: 'text', text, marks: [{ type: 'bold' }] }] }],
});

const ERASED_AT = new Date('2026-12-31T09:00:00Z');
const CONFIRMED_AT = new Date('2026-03-01T10:05:00Z');
const LAST_EMAIL_AT = new Date('2026-11-20T08:00:00Z');
const CHANNEL = '00000000-0000-4000-8000-000000375501';
const SUBSCRIBER_CHANNEL = '00000000-0000-4000-8000-000000375502';

const consent = (overrides: Record<string, unknown> = {}) => ({
  id: '00000000-0000-4000-8000-000000375510',
  code: 'newsletter_marketing',
  type: 'marketing' as const,
  text: rich('Send me the newsletter.'),
  language: 'pl-PL',
  salesChannelId: CHANNEL,
  grantedAt: new Date('2026-03-01T10:00:00Z'),
  source: 'cms-block' as const,
  withdrawnAt: null,
  ...overrides,
});

describe('toConsentProofRecords', () => {
  it('hands over every consent as a newsletter proof, with what was shown and the double opt-in', () => {
    const records = toConsentProofRecords({
      subscriber: { email: 's3755@example.test', confirmedAt: CONFIRMED_AT, salesChannelId: null },
      consents: [consent()],
      ending: 'subscriber_deleted',
      erasedAt: ERASED_AT,
      lastEmailAt: LAST_EMAIL_AT,
    });
    expect(records).toEqual([
      {
        kind: 'newsletter',
        proofId: '00000000-0000-4000-8000-000000375510',
        consentCode: 'newsletter_marketing',
        consentType: 'marketing',
        text: 'S3755 Send me the newsletter.',
        textRich: rich('Send me the newsletter.'),
        grantedAt: new Date('2026-03-01T10:00:00Z'),
        confirmedAt: CONFIRMED_AT,
        source: 'cms-block',
        language: 'pl-PL',
        salesChannelId: CHANNEL,
        senderName: null,
        notice: null,
        privacyPolicyUrl: null,
        endedAt: ERASED_AT,
        ending: 'subscriber_deleted',
        lastEmailAt: LAST_EMAIL_AT,
        address: 's3755@example.test',
        reference: null,
      },
    ]);
  });

  it('ends a withdrawn consent when it was withdrawn, as an unsubscribe, whatever erased the subscriber', () => {
    const withdrawnAt = new Date('2026-06-01T00:00:00Z');
    for (const ending of ['subscriber_deleted', 'anonymized'] as const) {
      const [record] = toConsentProofRecords({
        subscriber: { email: 's3755@example.test', confirmedAt: null, salesChannelId: null },
        consents: [consent({ withdrawnAt })],
        ending,
        erasedAt: ERASED_AT,
        lastEmailAt: null,
      });
      expect(record).toMatchObject({ endedAt: withdrawnAt, ending: 'unsubscribed', confirmedAt: null, lastEmailAt: null });
    }
  });

  it('ends a running consent with the erasure, and names the subscriber’s channel for a consent that recorded none', () => {
    const records = toConsentProofRecords({
      subscriber: { email: 's3755@example.test', confirmedAt: CONFIRMED_AT, salesChannelId: SUBSCRIBER_CHANNEL },
      consents: [consent(), consent({ id: '00000000-0000-4000-8000-000000375511', code: 'b_terms', type: 'other', salesChannelId: null })],
      ending: 'anonymized',
      erasedAt: ERASED_AT,
      lastEmailAt: null,
    });
    expect(records.map((record) => [record.proofId, record.ending, record.endedAt, record.salesChannelId])).toEqual([
      ['00000000-0000-4000-8000-000000375510', 'anonymized', ERASED_AT, CHANNEL],
      ['00000000-0000-4000-8000-000000375511', 'anonymized', ERASED_AT, SUBSCRIBER_CHANNEL],
    ]);
  });

  it('hands over nothing for a subscriber without consent records', () => {
    expect(
      toConsentProofRecords({
        subscriber: { email: 's3755@example.test', confirmedAt: null, salesChannelId: null },
        consents: [],
        ending: 'subscriber_deleted',
        erasedAt: ERASED_AT,
        lastEmailAt: null,
      }),
    ).toEqual([]);
  });
});

describe('erasureNoticeDue', () => {
  const archived = { archived: 1, alreadyArchived: 0, notArchived: 0, latestDeleteAfter: new Date('2034-01-01T12:00:00Z') };

  it('is due for a subscriber whose consents this erasure archived', () => {
    expect(erasureNoticeDue({ status: 'active', bounced: false, outcome: archived })).toBe(true);
    expect(erasureNoticeDue({ status: 'unsubscribed', bounced: false, outcome: archived })).toBe(true);
    expect(erasureNoticeDue({ status: 'deactivated', bounced: false, outcome: archived })).toBe(true);
  });

  it('is not due for a sign-up nobody confirmed, nor for an address that hard-bounced', () => {
    expect(erasureNoticeDue({ status: 'pending', bounced: false, outcome: archived })).toBe(false);
    expect(erasureNoticeDue({ status: 'active', bounced: true, outcome: archived })).toBe(false);
  });

  it('is not due when nothing was archived by this erasure: already archived by another, or no usable key', () => {
    expect(erasureNoticeDue({ status: 'active', bounced: false, outcome: { ...archived, archived: 0, alreadyArchived: 1 } })).toBe(false);
    expect(
      erasureNoticeDue({ status: 'active', bounced: false, outcome: { archived: 0, alreadyArchived: 0, notArchived: 2, latestDeleteAfter: null } }),
    ).toBe(false);
  });
});
