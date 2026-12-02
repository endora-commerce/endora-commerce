import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RegistrantJoinRequestView } from '@endora-commerce/contracts';
import { JoinRequestNotice } from '../../components/account/JoinRequestNotice';

/**
 * `specs/191-membership-join-requests/` T054 (FR-051, FR-052;
 * `contracts/storefront-api.md` §4) — the account home's notice of the
 * registrant's request: "Waiting to join {requestedName} (tax ID …)", its
 * state, a withdraw behind a confirmation while it is open, and the decided
 * states for 30 days; nothing when there is no request; a retry when the read
 * failed. English and Polish.
 */
const noop = async (): Promise<void> => undefined;

const REQUEST: RegistrantJoinRequestView = {
  id: '00000000-0000-4000-8000-000000000191',
  state: 'pending',
  requestedTaxId: 'PL5260250995',
  requestedName: 'Acme',
  note: null,
  createdAt: '2026-11-30T10:00:00.000Z',
  expiresAt: '2026-12-14T10:00:00.000Z',
  decidedAt: null,
  rejectionReason: null,
  version: 2,
};

const render = (request: RegistrantJoinRequestView | null | 'unavailable', locale = 'en-US') =>
  renderToString(<JoinRequestNotice request={request} locale={locale} withdrawAction={noop} />).replace(/<!-- -->/g, '');

describe('JoinRequestNotice (T054)', () => {
  it('renders nothing without a request', () => {
    expect(render(null)).toBe('');
  });

  it('a pending request: who it waits for, its state and a withdraw behind a confirmation', () => {
    const html = render(REQUEST);
    expect(html).toContain('Waiting to join Acme (tax ID PL5260250995)');
    expect(html).toContain('The company is deciding.');
    expect(html).toContain('Withdraw request');
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('name="expectedVersion" value="2"');
  });

  it('awaiting confirmation asks for the e-mail confirmation; no typed name names the tax ID alone', () => {
    const html = render({ ...REQUEST, state: 'awaiting_email_confirmation', requestedName: null });
    expect(html).toContain('Waiting to join the company with tax ID PL5260250995');
    expect(html).toContain('Confirm your e-mail address to send the request.');
  });

  it.each([
    ['approved', 'Your request was approved.'],
    ['withdrawn', 'You withdrew your request.'],
    ['expired', 'Your request expired without a decision.'],
  ] as const)('a %s request says so without a withdraw', (state, sentence) => {
    const html = render({ ...REQUEST, state, decidedAt: '2026-12-01T10:00:00.000Z' });
    expect(html).toContain(sentence);
    expect(html).not.toContain('Withdraw request');
  });

  it('a rejected request carries the reason when given', () => {
    const html = render({ ...REQUEST, state: 'rejected', decidedAt: '2026-12-01T10:00:00.000Z', rejectionReason: 'Not one of ours' });
    expect(html).toContain('Your request was declined.');
    expect(html).toContain('Not one of ours');
  });

  it('a failed read offers a retry', () => {
    const html = render('unavailable');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Your request to join a company could not be loaded.');
    expect(html).toContain('href="/account"');
  });

  it('speaks Polish', () => {
    const html = render(REQUEST, 'pl-PL');
    expect(html).toContain('Oczekiwanie na dołączenie do Acme (NIP PL5260250995)');
    expect(html).toContain('Wycofaj prośbę');
  });
});
