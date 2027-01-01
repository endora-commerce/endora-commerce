// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyCommunicationConsents } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * `specs/215-product-reviews/` T119, T124, contracts/communication-consents.md §7, §9 — the three pages
 * of the consent register: the withdrawal page an e-mail link leads to, *This link no longer works*, and
 * the customer's own list in the account.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  locale: 'en-US',
  session: null as string | null,
  me: null as unknown,
  consents: null as unknown,
  withdrawn: [] as unknown[],
  withdrawFails: false,
  present: [] as string[],
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/account',
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  permanentRedirect: () => undefined,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => h.session, clearSessionCookie: async () => undefined }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: h.locale,
    ctx: { locale: h.locale, salesChannelCode: 'default' },
    // Every module off unless a test names it: the pages belong to none of them.
    modules: { isPresent: (id: string) => h.present.includes(id), presentIds: h.present, absentIds: [] },
    urlState: { languages: [], aliases: [], current: h.locale },
  }),
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => {
    if (h.me instanceof Error) throw h.me;
    return h.me;
  },
}));
vi.mock('../../lib/api/communication-consents', () => ({
  getOwnConsents: async () => {
    if (h.consents instanceof Error) throw h.consents;
    return h.consents;
  },
  withdrawOwnConsent: async (...args: unknown[]) => {
    if (h.withdrawFails) throw new Error('down');
    h.withdrawn.push(args);
  },
  withdrawByConsentLink: async () => 'withdrawn',
}));

const { default: InvalidPage, generateMetadata } = await import('../../app/consent/withdraw/invalid/page');
const { default: WithdrawPage } = await import('../../app/consent/withdraw/page');
const { ConsentWithdrawForm } = await import('../../components/consent/ConsentWithdrawForm');
const { default: ListPage } = await import('../../app/(account)/account/communication-consents/page');
const { withdrawOwnConsentAction } = await import('../../app/(account)/account/communication-consents/actions');
const { offersConsentsPage } = await import('../../lib/consent/own-consents');
const { FocusOnFragment } = await import('../../components/account/FocusOnFragment');

const CONSENTS: MyCommunicationConsents = {
  offered: true,
  consents: [
    {
      id: '00000000-0000-4000-8000-0000000c0b01',
      shopName: 'Shop A',
      purposeCode: 'acme.follow_up',
      label: 'Follow-up e-mails',
      grantedAt: '2026-12-01T10:00:00.000Z',
      source: 'checkout',
      text: 'I agree to one <b>follow-up</b> e-mail.',
    },
    { id: '00000000-0000-4000-8000-0000000c0b02', shopName: null, purposeCode: 'acme.other', label: null, grantedAt: '2026-12-02T10:00:00.000Z', source: 'account', text: 'I agree to another.' },
  ],
};

let host: HTMLElement;
let root: Root | null = null;
beforeEach(() => {
  h.locale = 'en-US';
  h.session = null;
  h.me = { customerAccount: { id: 'a' } };
  h.consents = CONSENTS;
  h.withdrawn.length = 0;
  h.withdrawFails = false;
  h.present = [];
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host.remove();
  window.location.hash = '';
});
const show = (node: ReactNode): void => {
  root = createRoot(host);
  act(() => root!.render(node));
};
const html = async (page: Promise<ReactNode>): Promise<HTMLElement> => {
  const el = document.createElement('div');
  el.innerHTML = renderToString(await page);
  return el;
};
const links = (el: HTMLElement): Array<[string, string]> =>
  [...el.querySelectorAll('a')].map((a) => [a.textContent ?? '', a.getAttribute('href') ?? '']);

describe('This link no longer works', () => {
  it('offers a signed-out visitor sign-in that returns to their consents, and the way to a new password', async () => {
    const page = await html(InvalidPage());
    expect(page.querySelector('h1')?.textContent).toBe('This link no longer works');
    expect(page.textContent).toContain('sign in and your e-mail consents open straight away');
    expect(links(page)).toEqual([
      ['Sign in to manage e-mail consents', '/login?next=%2Faccount%2Fcommunication-consents%3Fat%3Dconsents'],
      ['Forgot your password?', '/password-reset/request'],
    ]);
    expect(page.querySelectorAll('.btn--primary')).toHaveLength(1);
  });

  it('offers a signed-in customer their consents, and nothing about signing in', async () => {
    h.session = 'live';
    const page = await html(InvalidPage());
    expect(links(page)).toEqual([['Manage e-mail consents', '/account/communication-consents#consents']]);
    expect(page.textContent).not.toContain('sign in');
  });

  it('takes a session that has ended for signed out', async () => {
    h.session = 'stale';
    h.me = new StorefrontApiError(401, 'UNAUTHENTICATED', 'no');
    expect(links(await html(InvalidPage()))[0]![1]).toContain('/login?next=');
  });

  it('offers no way into a store closed to the customer', async () => {
    h.session = 'live';
    h.me = new StorefrontApiError(403, 'SALES_CHANNEL_NOT_PERMITTED', 'no');
    const page = await html(InvalidPage());
    expect(links(page)).toEqual([]);
    expect(page.textContent).toContain('Your account has no access to this store');
    expect(page.textContent).not.toContain('sign in');
  });

  it('takes a session a closed store does not recognise for signed out', async () => {
    h.session = 'stale';
    h.me = new StorefrontApiError(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED', 'no');
    expect(links(await html(InvalidPage()))[0]![1]).toContain('/login?next=');
  });

  it('is in the language of the link, is not indexed, and reads nothing of its address', async () => {
    h.locale = 'pl-PL';
    const page = await html(InvalidPage());
    expect(page.querySelector('h1')?.textContent).toBe('Ten link już nie działa');
    expect(links(page)[0]![0]).toBe('Zaloguj się, aby zarządzać zgodami na e-maile');
    expect(await generateMetadata()).toEqual({ title: 'Ten link już nie działa · Industria', robots: { index: false, follow: false } });
    // The page takes no props, so no query, token or reason can reach what it renders.
    expect(InvalidPage).toHaveLength(0);
  });
});

/** SC-013 — the consent register is not part of `product_reviews`, so its pages do not change with it. */
describe('with `product_reviews` on and off', () => {
  const pages: Array<[string, string | null, () => Promise<ReactNode>]> = [
    ['This link no longer works, signed out', null, () => InvalidPage()],
    ['This link no longer works, signed in', 'live', () => InvalidPage()],
    ['the withdrawal page', null, () => WithdrawPage()],
    ['E-mail consents', 'live', () => ListPage({ searchParams: Promise.resolve({}) })],
  ];
  it.each(pages)('%s is the same page', async (_, session, page) => {
    h.session = session;
    const off = (await html(page())).innerHTML;
    h.present = ['product_reviews'];
    expect((await html(page())).innerHTML).toBe(off);
    expect(off).not.toBe('');
  });

  it.each([
    [null, '/login?next=%2Faccount%2Fcommunication-consents%3Fat%3Dconsents'],
    ['live', '/account/communication-consents#consents'],
  ])('leads to the consents with the module on (session: %s)', async (session, href) => {
    h.session = session;
    h.present = ['product_reviews'];
    expect(links(await html(InvalidPage()))[0]![1]).toBe(href);
  });
});

describe('the withdrawal page', () => {
  it('asks, and withdraws nothing by being opened', async () => {
    const page = await html(WithdrawPage());
    expect(page.querySelectorAll('button')).toHaveLength(1);
    expect(page.querySelector('button')?.textContent).toBe('Withdraw consent');
    expect(page.querySelector('[role="status"]')?.textContent).toBe('');
  });

  it('confirms in place, and moves focus to the confirmation', async () => {
    show(<ConsentWithdrawForm action={async () => 'withdrawn'} locale="en-US" />);
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('h1')?.textContent).toBe('Your consent is withdrawn');
    expect(host.querySelector('button')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('h1'));
  });

  it('asks to open the link again when it was open for too long, and never says the link is dead', async () => {
    show(<ConsentWithdrawForm action={async () => 'expired'} locale="en-US" />);
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('h1')?.textContent).toBe('Please open the link again');
    expect(host.textContent).toContain('Open the link in your e-mail again');
    // It may have been withdrawn in another tab, and a browser that blocks cookies comes back here each time.
    expect(host.textContent).not.toContain('Nothing has changed');
    expect(host.textContent).toContain('allow cookies for this store first');
    expect(host.textContent).not.toContain('no longer works');
    expect(host.querySelector('button')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('h1'));
  });

  it('says in the region already there that it could not, and keeps the button as the retry', async () => {
    show(<ConsentWithdrawForm action={async () => 'unavailable'} locale="en-US" />);
    const region = host.querySelector('[role="status"]');
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="status"]')).toBe(region);
    expect(region?.textContent).toBe("We couldn't withdraw your consent just now. Nothing has changed — please try again.");
    expect(host.querySelector('button')?.disabled).toBe(false);
  });
});

describe('E-mail consents in the account', () => {
  const open = (params: Record<string, string> = {}): Promise<ReactNode> => ListPage({ searchParams: Promise.resolve(params) });

  it('lists each consent with the text agreed to, and a button to withdraw it', async () => {
    h.session = 'live';
    const page = await html(open());
    const heading = page.querySelector('#consents')!;
    expect(heading.textContent).toBe('E-mail consents');
    expect(heading.getAttribute('tabindex')).toBe('-1');
    const items = [...page.querySelectorAll('li')];
    expect(items).toHaveLength(2);
    expect(items[0]!.querySelector('h2')?.textContent).toBe('Follow-up e-mails');
    // The stored text is text, whatever it holds.
    expect(items[0]!.textContent).toContain('I agree to one <b>follow-up</b> e-mail.');
    expect(items[0]!.textContent).toContain('at checkout');
    // The module of the second consent is off: no label, and still withdrawable.
    expect(items[1]!.querySelector('h2')).toBeNull();
    expect(items[1]!.textContent).toContain('I agree to another.');
    expect(items.map((li) => li.querySelector('input[name="consentId"]')?.getAttribute('value'))).toEqual(CONSENTS.consents.map(({ id }) => id));
    // Each names the shop it was given in; a shop that is gone is not named.
    expect(items[0]!.textContent).toContain('Shop: Shop A');
    expect(items[1]!.textContent).not.toContain('Shop:');
    for (const li of items) {
      const described = li.querySelector('button')!.getAttribute('aria-describedby')!;
      expect(li.querySelector(`[id="${described}"]`)?.textContent).toContain('I agree');
    }
    expect(items.map((li) => li.querySelector('button')!.getAttribute('aria-label'))).toEqual(['Withdraw: Follow-up e-mails, Shop A', null]);
  });

  it('answers with none, too', async () => {
    h.session = 'live';
    h.consents = { consents: [], offered: false };
    expect((await html(open())).textContent).toContain("You haven't agreed to receive any e-mails.");
  });

  it('says when the list cannot be read, and never that it is empty', async () => {
    h.session = 'live';
    h.consents = new Error('down');
    const page = await html(open());
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("couldn't load");
    expect(page.textContent).not.toContain("haven't agreed");
  });

  it('sends a signed-out visitor to sign in, and back to the list', async () => {
    await expect(open()).rejects.toThrow('REDIRECT /login?next=%2Faccount%2Fcommunication-consents%3Fat%3Dconsents');
  });

  it('puts nothing but a well-formed id into the address', async () => {
    h.session = 'live';
    const form = new FormData();
    form.set('consentId', 'Call us now');
    await expect(withdrawOwnConsentAction(form)).rejects.toThrow(/^REDIRECT \/account\/communication-consents\?status=withdrawn$/);
  });

  it('withdraws one, says so and moves focus to the heading', async () => {
    h.session = 'live';
    const form = new FormData();
    form.set('consentId', '00000000-0000-4000-8000-0000000c0b02');
    await expect(withdrawOwnConsentAction(form)).rejects.toThrow('REDIRECT /account/communication-consents?status=withdrawn&consent=00000000-0000-4000-8000-0000000c0b02');
    expect(h.withdrawn).toEqual([['live', { locale: 'en-US', salesChannelCode: 'default' }, '00000000-0000-4000-8000-0000000c0b02']]);
    const page = await html(open({ status: 'withdrawn' }));
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Your consent is withdrawn.');
    expect(page.querySelector('[data-focus-target="consents"]')).not.toBeNull();
  });

  it('says so and moves focus again after a second withdrawal in a row', async () => {
    h.session = 'live';
    const withdrawn = (consent: string): Promise<ReactNode> => open({ status: 'withdrawn', consent });
    show(await withdrawn('00000000-0000-4000-8000-0000000c0b02'));
    const region = host.querySelector('[role="status"]')!;
    const first = region.firstChild;
    host.querySelector('button')!.focus();
    const second = await withdrawn('00000000-0000-4000-8000-0000000c0b01');
    act(() => root!.render(second));
    expect(host.querySelector('[role="status"]')).toBe(region);
    expect(region.textContent).toBe('Your consent is withdrawn.');
    expect(region.firstChild).not.toBe(first);
    expect(document.activeElement?.id).toBe('consents');
  });

  it('says when it could not withdraw, and shows nothing for a status it does not know', async () => {
    h.session = 'live';
    h.withdrawFails = true;
    await expect(withdrawOwnConsentAction(new FormData())).rejects.toThrow('REDIRECT /account/communication-consents?status=error');
    expect((await html(open({ status: 'error' }))).querySelector('[role="alert"]')?.textContent).toContain("couldn't withdraw");
    const crafted = await html(open({ status: 'evil sentence' }));
    expect(crafted.querySelector('[role="alert"]')).toBeNull();
    expect(crafted.innerHTML).not.toContain('evil');
  });

  it('is in the account menu while there is a consent or a module that asks for one', async () => {
    expect(await offersConsentsPage('s')).toBe(true);
    h.consents = { consents: [], offered: true };
    expect(await offersConsentsPage('s')).toBe(true);
    h.consents = { consents: CONSENTS.consents, offered: false };
    expect(await offersConsentsPage('s')).toBe(true);
    h.consents = { consents: [], offered: false };
    expect(await offersConsentsPage('s')).toBe(false);
    h.consents = new Error('down');
    expect(await offersConsentsPage('s')).toBe(false);
  });
});

describe('the focus of a visitor who came through sign-in', () => {
  it.each([
    ['?at=consents', true],
    ['#consents', true],
    ['', false],
    ['?at=other', false],
    ['#other', false],
  ])('at "%s" lands on the heading: %s', (address, focused) => {
    window.history.replaceState(null, '', `/account/communication-consents${address}`);
    show(
      <>
        <h2 id="consents" tabIndex={-1}>
          E-mail consents
        </h2>
        <FocusOnFragment targetId="consents" />
      </>,
    );
    expect(document.activeElement?.id === 'consents').toBe(focused);
  });
});
