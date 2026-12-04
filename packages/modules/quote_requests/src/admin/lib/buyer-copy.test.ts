import { describe, expect, it } from 'vitest';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * `specs/199-quote-request-parties/` checkpoint B item 20 (owner decision) — the role a quote is
 * for is the buyer / nabywca. The sentences said for any buyer name it so; "branch / oddział"
 * stays only where the tree itself is meant (the P7 hand-over, the "Branch: {name}" group, the
 * no-rollup hint, the branch search). The page tests resolve keys, so the words are pinned here.
 */
const own = (locale: Record<string, string>): Record<string, string> => locale;

const ROLE_KEYS = [
  'parties.contact.none',
  'parties.contact.noneHelp',
  'parties.candidates.loading',
  'parties.candidates.error',
  'parties.payer.kind.stored',
  'parties.payer.required',
  'parties.dialog.payerStays',
  'parties.dialog.payerLeavesBranch',
  'parties.dialog.currentPayerGone',
  'parties.dialog.currentContactNeutral.active',
  'parties.dialog.branchHint',
  'errors.RFQ_PARTY_CHANGE_NOT_ALLOWED',
  'errors.RFQ_PARTY_CHANGE_NOT_ALLOWED.status',
  'errors.RFQ_PARTY_CHANGE_NOT_ALLOWED.shared',
  'errors.RFQ_PARTY_CHANGE_NOT_ALLOWED.channel',
  'errors.RFQ_PAYER_NOT_CANDIDATE',
  'errors.RFQ_PAYER_NOT_CANDIDATE.not_candidate',
  'errors.RFQ_PAYER_NOT_CANDIDATE.different_customer',
  'errors.RFQ_PAYER_NOT_CANDIDATE.stale',
] as const;

describe('the role sentences name the buyer, not the branch (199 item 20)', () => {
  it('says buyer in English and nabywca in Polish, never branch / oddział', () => {
    for (const key of ROLE_KEYS) {
      expect(own(en)[key], key).toMatch(/buyer/i);
      expect(own(en)[key], key).not.toMatch(/branch/i);
      expect(own(pl)[key], key).toMatch(/nabyw/i);
      expect(own(pl)[key], key).not.toMatch(/oddzia/i);
    }
  });

  it('words the payer hint of the create form as the owner gave it', () => {
    expect(own(en)['parties.payer.required']).toBe('This buyer has several payers. Choose the payer to save the quote.');
    expect(own(pl)['parties.payer.required']).toBe('Ten nabywca ma kilku płatników. Wybierz płatnika, aby zapisać ofertę.');
  });

  it('says the contact choice was cleared, not reset', () => {
    expect(own(pl)['parties.contact.reset']).toBe(
      'Wybór osoby kontaktowej został wyczyszczony: wybrany kanał jej nie oferuje.',
    );
    expect(own(en)['parties.contact.reset']).toBe('The contact choice was cleared: the chosen channel does not offer it.');
  });
});

/**
 * `specs/199-quote-request-parties/` checkpoint B item 20 (b) — the `409 RFQ_CHANNEL_MISMATCH`
 * sentences say "sales channel / kanał sprzedaży", the owner's words the storefront also uses.
 */
describe('the channel mismatch names the sales channel (199 item 20)', () => {
  it('uses the owner sentences, named and unnamed, in both languages', () => {
    expect(own(en)['errors.RFQ_CHANNEL_MISMATCH']).toBe(
      'This quote was prepared for the “{salesChannelName}” sales channel, which has no online store to order from. Ask your sales representative to place the order.',
    );
    expect(own(en)['errors.RFQ_CHANNEL_MISMATCH.unnamed']).toBe(
      'This quote was prepared for a sales channel that has no online store to order from. Ask your sales representative to place the order.',
    );
    expect(own(pl)['errors.RFQ_CHANNEL_MISMATCH']).toBe(
      'Ta oferta została przygotowana dla kanału sprzedaży „{salesChannelName}”, który nie ma sklepu internetowego, w którym można ją zamówić. Poproś opiekuna handlowego o złożenie zamówienia.',
    );
    expect(own(pl)['errors.RFQ_CHANNEL_MISMATCH.unnamed']).toBe(
      'Ta oferta została przygotowana dla kanału sprzedaży, który nie ma sklepu internetowego, w którym można ją zamówić. Poproś opiekuna handlowego o złożenie zamówienia.',
    );
  });
});

/**
 * Owner manual test 2026-12-04 ("fix every finding"): the create screen's parties card and the
 * dialog that changes them speak of the quote's parties, not "the customer" — the card holds the
 * buyer, the payer and the contact. The card title and the two buyer-channel warnings are this
 * module's own keys, so core's `rfqCreate.*` stays as other screens read it.
 */
describe('the parties card and dialog are named the quote parties (owner manual test 2026-12-04)', () => {
  it('names the card, the dialog, its button, its toast and its re-read refusal so, in both languages', () => {
    expect(own(en)['parties.section']).toBe('Quote parties');
    expect(own(pl)['parties.section']).toBe('Strony oferty');
    for (const key of ['parties.change', 'parties.dialog.title'] as const) {
      expect(own(en)[key]).toBe('Change quote parties');
      expect(own(pl)[key]).toBe('Zmień strony oferty');
    }
    expect(own(en)['parties.dialog.saved']).toBe('Quote parties updated.');
    expect(own(pl)['parties.dialog.saved']).toBe('Zaktualizowano strony oferty.');
    expect(own(en)['parties.dialog.closedAfterReread']).toBe('{message} The parties of this quote can no longer be changed.');
    expect(own(pl)['parties.dialog.closedAfterReread']).toBe('{message} Stron tej oferty nie można już zmienić.');
  });

  it('says the buyer, not the customer, in the create screen channel warnings', () => {
    for (const key of ['parties.create.noChannelWarning', 'parties.create.channelsLoadError'] as const) {
      expect(own(en)[key], key).toMatch(/buyer/);
      expect(own(en)[key], key).not.toMatch(/customer/i);
      expect(own(pl)[key], key).toMatch(/nabyw/);
      expect(own(pl)[key], key).not.toMatch(/klient/i);
    }
  });
});
