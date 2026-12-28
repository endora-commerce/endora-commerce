import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { RfqDetailActions } from '../../components/rfq/RfqDetailActions';
import { rfqValidity, rfqValidityGate } from '../../lib/quote-requests/validity';
import type { RfqStatus } from '../../lib/api/rfq';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * The second half of the owner's decision of 2026-08-29: once the date is on
 * screen, Accept and Place order refuse to be pressed past it — with the reason
 * beside them rather than only inside the failure.
 *
 * Asserted from the markup the server sends, which is where `disabled` and
 * `aria-describedby` actually are.
 */
const NOW = new Date('2026-08-29T12:00:00.000Z');
const FUTURE = '2026-09-12T09:14:00.000Z';
const PAST = '2026-08-12T09:14:00.000Z';

async function noop(): Promise<void> {}

function render(input: {
  status: RfqStatus;
  awaiting: boolean;
  expiresAt: string | null;
  locale?: string;
  convertRefusal?: 'head_office_contact' | null;
  canConvert?: boolean;
  canResubmit?: boolean;
  awaitingSeller?: boolean;
}): string {
  const gate = rfqValidityGate({
    status: input.status,
    awaitingCustomerRevisionAcceptance: input.awaiting,
    validity: rfqValidity(input.expiresAt, NOW),
  });
  return renderToString(
    <RfqDetailActions
      rfqId="11111111-2222-4333-8444-555555555555"
      status={input.status}
      currentRevisionNumber={7}
      awaitingCustomerRevisionAcceptance={input.awaiting}
      gate={gate}
      locale={input.locale ?? 'en-US'}
      acceptAction={noop}
      rejectAction={noop}
      convertAction={noop}
      resubmitAction={noop}
      convertRefusal={input.convertRefusal ?? null}
      awaitingSeller={input.awaitingSeller ?? false}
      {...(input.canConvert !== undefined ? { canConvert: input.canConvert } : {})}
      {...(input.canResubmit !== undefined ? { canResubmit: input.canResubmit } : {})}
    />,
  );
}

/**
 * `renderToString` emits `disabled=""` for a disabled button and nothing at all
 * for an enabled one, so counting the attribute is how "this control refuses to
 * be pressed" is measured here.
 */
function disabledCount(html: string): number {
  return html.split('disabled=""').length - 1;
}

describe('a deadline still ahead', () => {
  it('leaves Accept pressable and says nothing about validity', () => {
    const html = render({ status: 'Pending', awaiting: true, expiresAt: FUTURE });
    expect(html).toContain('Accept revision');
    expect(disabledCount(html)).toBe(0);
    expect(html).not.toContain('rfq-validity-notice');
    expect(html).not.toContain('validity period has ended');
  });

  it('leaves Place order pressable on an approved quote', () => {
    const html = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE });
    expect(html).toContain('Place order from this quote');
    expect(disabledCount(html)).toBe(0);
    expect(html).not.toContain('rfq-validity-notice');
  });
});

describe('a deadline that has passed', () => {
  it('disables Accept and puts the reason next to it, not inside the control', () => {
    const html = render({ status: 'Pending', awaiting: true, expiresAt: PAST });
    expect(disabledCount(html)).toBe(1);
    // The reason is visible text above the row, and the control points at it —
    // a disabled button is out of the tab order and announces nothing.
    expect(html).toContain('id="rfq-validity-notice"');
    expect(html).toContain('aria-describedby="rfq-validity-notice"');
    expect(html).toContain('validity period has ended');
    // The control is disabled, never removed: a buyer who cannot find the
    // button they used yesterday learns nothing from its absence.
    expect(html).toContain('Accept revision');
  });

  it('leaves Reject pressable on the same lapsed offer', () => {
    // !1137 gates accept and nothing else here: refusing the decline would
    // leave the buyer no way to clear a row they have been told is dead.
    const html = render({ status: 'Pending', awaiting: true, expiresAt: PAST });
    expect(html).toContain('>Reject<');
    expect(disabledCount(html)).toBe(1);
  });

  it('disables Place order on a lapsed approved quote and names the dead end', () => {
    const html = render({ status: 'Approved', awaiting: false, expiresAt: PAST });
    expect(disabledCount(html)).toBe(1);
    expect(html).toContain('aria-describedby="rfq-validity-notice"');
    expect(html).toContain('deadline can no longer be moved');
    expect(html).toContain('submit the request again');
  });

  it('promotes the remedy to the one filled button in the view', () => {
    const lapsed = render({ status: 'Approved', awaiting: false, expiresAt: PAST });
    // Place order keeps `btn--dark` but is inert; the live filled button is
    // the resubmit, which is the one thing that works.
    expect(lapsed).toContain('class="btn btn--dark">Submit again</button>');

    const live = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE });
    expect(live).toContain('class="btn btn--outline">Submit again</button>');
  });

  it('renders the remedy button in the language the sentence is written in', () => {
    const html = render({ status: 'Approved', awaiting: false, expiresAt: PAST, locale: 'pl-PL' });
    expect(html).toContain('Złóż ponownie');
    expect(html).toContain('Zaakceptowana oferta straciła ważność');
    expect(html).not.toContain('Submit again');
  });
});

describe('no deadline at all', () => {
  it('behaves exactly as it did before this change', () => {
    for (const input of [
      { status: 'Pending' as const, awaiting: true },
      { status: 'Approved' as const, awaiting: false },
    ]) {
      const html = render({ ...input, expiresAt: null });
      expect(disabledCount(html)).toBe(0);
      expect(html).not.toContain('rfq-validity-notice');
      expect(html).not.toContain('aria-describedby');
    }
  });
});

describe('a status the deadline decides nothing for', () => {
  it('offers only the resubmit, unpromoted, and no warning', () => {
    const html = render({ status: 'Completed', awaiting: false, expiresAt: PAST });
    expect(disabledCount(html)).toBe(0);
    expect(html).not.toContain('rfq-validity-notice');
    expect(html).toContain('class="btn btn--outline">Submit again</button>');
  });
});

/**
 * Issue #85: the four controls on this row were Polish literals, so a shop
 * running in English offered its buyer `Akceptuj wersję` beside an English
 * validity sentence. Every visible word is now a catalogue key, asserted from
 * the server-rendered markup in both languages the catalogue carries.
 */
describe('the action row speaks the page language', () => {
  const POLISH = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;

  it('renders every control in English for an English shop, with no Polish left', () => {
    const awaiting = render({ status: 'Pending', awaiting: true, expiresAt: FUTURE });
    expect(awaiting).toContain('>Accept revision<');
    expect(awaiting).toContain('>Reject<');
    expect(awaiting).toContain('placeholder="Reason for rejection (optional)"');
    expect(awaiting).not.toMatch(POLISH);

    const approved = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE });
    expect(approved).toContain('>Place order from this quote<');
    expect(approved).not.toMatch(POLISH);
  });

  it('renders every control in Polish for a Polish shop', () => {
    const awaiting = render({ status: 'Pending', awaiting: true, expiresAt: FUTURE, locale: 'pl-PL' });
    expect(awaiting).toContain('>Akceptuj wersję<');
    expect(awaiting).toContain('>Odrzuć<');
    expect(awaiting).toContain('placeholder="Powód odrzucenia (opcjonalny)"');
    expect(awaiting).not.toContain('Accept revision');

    const approved = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE, locale: 'pl-PL' });
    expect(approved).toContain('>Złóż zamówienie z tej oferty<');
    expect(approved).not.toContain('Place order from this quote');
  });
});

/**
 * `specs/199-quote-request-parties/` checkpoint B D-8 — the server refuses to convert a quote of
 * another Organization (a head-office contact on a branch's quote, `head_office_contact`). The
 * page says so up front, in place of a button that could only be refused.
 */
describe('Place order for a quote of another organization (199 D-8)', () => {
  const sentence = (locale: string): string =>
    tForLocale(locale)('account.quoteRequest.error.RFQ_PARTY_CHANGE_NOT_ALLOWED.head_office_contact');

  it('offers Place order to a viewer of the quote organization (a branch user)', () => {
    const html = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE });
    expect(html).toContain('>Place order from this quote<');
    expect(html).not.toContain(sentence('en-US'));
  });

  it('shows an info note and disabled Place order + Submit again to a head-office viewer (issue #2371)', () => {
    const html = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE, convertRefusal: 'head_office_contact' });
    expect(html).toContain(sentence('en-US'));
    expect(html).toMatch(/role="note"/);
    expect(html).toContain('id="rfq-convert-refusal-notice"');
    // Not the secondary muted ink that made the refusal easy to miss.
    expect(html).not.toMatch(/class="[^"]*\bmuted\b[^"]*"[^>]*>[\s\S]*?This quote was prepared for a branch/);
    expect(html).toContain('>Place order from this quote<');
    expect(html).toContain('>Submit again<');
    expect(disabledCount(html)).toBe(2);
    expect(html).toContain('aria-describedby="rfq-convert-refusal-notice"');
    // No live convert / resubmit forms — the controls explain the missing actions, they do not submit.
    expect(html).not.toMatch(/<form[^>]*>[\s\S]*Place order from this quote/);
    expect(html).not.toMatch(/<form[^>]*>[\s\S]*Submit again/);
    const pl = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE, convertRefusal: 'head_office_contact', locale: 'pl-PL' });
    expect(pl).toContain(sentence('pl-PL'));
    expect(pl).toMatch(/role="note"/);
  });

  // `specs/219-quote-base-document/` (FR-054) — *Submit again* is all a Superseded quote keeps, so
  // a head-office viewer meets it disabled and told why, as on a Canceled one.
  it.each(['Canceled', 'Superseded'] as const)('explains the missing Submit again on a %s quote for a head-office viewer (issue #2371.3)', (status) => {
    const html = render({ status, awaiting: false, expiresAt: FUTURE, convertRefusal: 'head_office_contact' });
    expect(html).toContain(sentence('en-US'));
    expect(html).toMatch(/role="note"/);
    expect(html).toContain('>Submit again<');
    expect(html).not.toContain('Place order from this quote');
    expect(disabledCount(html)).toBe(1);
    expect(html).toContain('aria-describedby="rfq-convert-refusal-notice"');
  });

  it('says nothing about it while the quote is still awaiting a decision', () => {
    const html = render({ status: 'Pending', awaiting: true, expiresAt: FUTURE, convertRefusal: 'head_office_contact' });
    expect(html).not.toContain(sentence('en-US'));
  });

  it('keeps the note when the viewer has neither convert nor resubmit ability', () => {
    const html = render({
      status: 'Approved',
      awaiting: false,
      expiresAt: FUTURE,
      convertRefusal: 'head_office_contact',
      canConvert: false,
      canResubmit: false,
    });
    expect(html).toContain(sentence('en-US'));
    expect(html).toMatch(/role="note"/);
    expect(html).not.toContain('Place order from this quote');
    expect(html).not.toContain('Submit again');
  });
});

describe('a quote with a line only the seller can complete (#3558)', () => {
  it('says so and keeps Place order from being pressed', () => {
    for (const locale of ['en-US', 'pl-PL']) {
      const html = render({ status: 'Approved', awaiting: false, expiresAt: FUTURE, awaitingSeller: true, locale });
      expect(html).toContain(tForLocale(locale)('account.quoteRequest.error.QUOTE_AWAITING_SELLER'));
      expect(html).toContain('aria-describedby="rfq-awaiting-seller-notice"');
      expect(disabledCount(html)).toBe(1);
    }
  });

  it('leaves the acceptance of an offer open: the price is not what is missing', () => {
    const html = render({ status: 'Pending', awaiting: true, expiresAt: FUTURE, awaitingSeller: true });
    expect(html).toContain('id="rfq-awaiting-seller-notice"');
    expect(disabledCount(html)).toBe(0);
  });
});
