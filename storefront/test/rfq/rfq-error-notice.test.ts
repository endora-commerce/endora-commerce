import { describe, expect, it } from 'vitest';
import { quoteRequestErrorText } from '../../lib/quote-requests/error-notice';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * `specs/199-quote-request-parties/` FR-024 — a conversion refused because the quote's store has no
 * online store names that sales channel. The URL carries only the code (`?error=RFQ_CHANNEL_MISMATCH`, issue
 * #745); the name comes from the buyer's own quote detail (`salesChannelName`), never from the URL.
 */

const STORE = 'EU store';
const UUID = '11111111-2222-4333-8444-555555555555';

describe('quoteRequestErrorText — the channel refusal names the quote store (199 FR-024)', () => {
  it.each(['en-US', 'pl-PL'])('names the store from the quote detail (%s)', (locale) => {
    const text = quoteRequestErrorText({ error: 'RFQ_CHANNEL_MISMATCH' }, { salesChannelName: STORE }, locale);
    expect(text).toContain(STORE);
    expect(text).not.toMatch(/\{channel\}|RFQ_/);
  });

  it('says the sentence without a name when the quote store has none', () => {
    const t = tForLocale('en-US');
    const unnamed = t('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH');
    expect(quoteRequestErrorText({ error: 'RFQ_CHANNEL_MISMATCH' }, { salesChannelName: null }, 'en-US')).toBe(unnamed);
    expect(quoteRequestErrorText({ error: 'RFQ_CHANNEL_MISMATCH' }, { salesChannelName: '   ' }, 'en-US')).toBe(unnamed);
  });

  it('says the sentence without a name when an older backend sends no name', () => {
    const t = tForLocale('pl-PL');
    expect(quoteRequestErrorText({ error: 'RFQ_CHANNEL_MISMATCH' }, {}, 'pl-PL')).toBe(
      t('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH'),
    );
  });

  it('keeps the unnamed token\'s own sentence, even when the detail names a store', () => {
    const t = tForLocale('en-US');
    expect(quoteRequestErrorText({ error: 'RFQ_CHANNEL_MISMATCH.unnamed' }, { salesChannelName: STORE }, 'en-US')).toBe(
      t('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH.unnamed'),
    );
  });

  it('never prints a name, id or sentence a crafted URL carries', () => {
    const crafted = {
      error: 'RFQ_CHANNEL_MISMATCH',
      salesChannelName: 'Call +48 000 000 000 to pay',
      salesChannelId: UUID,
      channel: 'Evil store',
    };
    for (const name of [null, undefined, STORE]) {
      const text = quoteRequestErrorText(crafted, { salesChannelName: name }, 'en-US') ?? '';
      expect(text).not.toMatch(/Call \+48|Evil store/);
      expect(text).not.toContain(UUID);
    }
    // A code that is no code still reads as the generic failure, never as itself.
    const unknown = quoteRequestErrorText({ error: 'Visit evil.example' }, { salesChannelName: STORE }, 'en-US');
    expect(unknown).toBe(tForLocale('en-US')('account.quoteRequest.error.FAILED'));
    // A repeated parameter (`?error=a&error=b`) is not a code.
    expect(quoteRequestErrorText({ error: ['RFQ_CHANNEL_MISMATCH', 'x'] }, { salesChannelName: STORE }, 'en-US')).toBeNull();
  });

  it('says nothing without an error, and every other code as before', () => {
    expect(quoteRequestErrorText({}, { salesChannelName: STORE }, 'en-US')).toBeNull();
    expect(quoteRequestErrorText({ error: '' }, { salesChannelName: STORE }, 'en-US')).toBeNull();
    const t = tForLocale('en-US');
    expect(quoteRequestErrorText({ error: 'CONVERT_FAILED' }, { salesChannelName: STORE }, 'en-US')).toBe(
      t('account.quoteRequest.convertFailed'),
    );
  });
});

// Checkpoint B item 20 (owner decision): one word, "sales channel", and the base sentence is the
// unnamed one, so a code without a name reads the same whichever spelling the URL carried.
describe('the channel mismatch wording (owner decision)', () => {
  it.each(['en-US', 'pl-PL'])('says "sales channel" and keeps the base and unnamed sentences one (%s)', (locale) => {
    const t = tForLocale(locale);
    expect(t('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH')).toBe(t('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH.unnamed'));
  });

  it('uses the decided sentences', () => {
    expect(tForLocale('en-US')('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH.named')).toBe(
      'This quote was prepared for the “{channel}” sales channel, which has no online store to order from. Ask your sales representative to place the order.',
    );
    expect(tForLocale('pl-PL')('account.quoteRequest.error.RFQ_CHANNEL_MISMATCH.unnamed')).toBe(
      'Ta oferta została przygotowana dla kanału sprzedaży, który nie ma sklepu internetowego, w którym można ją zamówić. Poproś opiekuna handlowego o złożenie zamówienia.',
    );
  });
});
