import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { MeResult } from '../../../lib/api/account';
import type { AddressSummary } from '../../../lib/api/organization';
import type { CreditLimitView } from '../../../lib/api/credit-limit';
import { CreditLimitWidget } from '../../../components/CreditLimitWidget';
import { POLISH_DIACRITIC, visibleText } from './text';

/**
 * Issue #85 — the account shell and the organization pages render the shop's
 * language: the sidebar, the profile (role and organization status were codes
 * until now), the password, preferences and newsletter pages, both address
 * books, the members and carts pages, and the credit-limit widget's counted
 * sentence, in `en-US` and `pl-PL`.
 *
 * Feature 170 (FR-056, FR-058) — the role is the member's organization role,
 * named by the API in the page's language, and the profile lists what it
 * allows. The cart-approval policy page is gone (OR-3): approval follows the
 * role.
 */

let locale = 'en-US';
let ownPermissions: Array<{ code: string; label: string; description: string }> = [];
let ownRoleReads = 0;
let ownRoleFails = false;

const me: MeResult = {
  customerAccount: {
    id: 'acc-1',
    organizationId: 'org-1',
    email: 'anna@example.com',
    firstName: 'Anna',
    lastName: 'Nowak',
    organizationRole: { id: '00000000-0000-4000-8000-0000000000a1', kind: 'administrator', name: 'Administrator' },
    // The Administrator holds every code; these are the ones the pages read.
    permissions: ['carts.create', 'carts.approve', 'addresses.manage'],
    emailVerifiedAt: '2026-01-01T00:00:00.000Z',
    twoFactorEnabled: false,
    preferredLanguage: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  organization: {
    id: 'org-1',
    name: 'Acme',
    taxId: '1234567890',
    status: 'active',
    vatStatus: 'vat_payer',
    isPersonal: false,
    registeredAddress: { street: 'Main 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
    legalName: null,
    version: 1,
    canTransact: true,
    moderationMessage: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  impersonation: null,
};

const address: AddressSummary = {
  id: 'a1',
  organizationId: 'org-1',
  kind: 'billing',
  recipientName: 'Acme',
  street: 'Main 1',
  city: 'Krakow',
  postalCode: '30-001',
  country: 'PL',
  phone: null,
  isDefault: true,
};

vi.mock('../../../lib/session', () => ({
  getSessionCookie: async () => 'session-cookie',
  getAnonCartCookie: async () => undefined,
  clearSessionCookie: async () => undefined,
}));
vi.mock('../../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    config: { currencies: [{ code: 'PLN' }] },
    defaultCurrency: 'PLN',
    // Issue #652 — the account page's e-mail-language row reads the channel's languages.
    urlState: { languages: [], aliases: [], current: locale },
  }),
}));
vi.mock('../../../lib/dictionary/client', () => ({ fetchDictionary: async () => ({ languages: [] }) }));
/** `specs/173-b2c-address-book-merge/` — `/addresses` is the B2C customer's page; a company member is sent on. */
let personal = false;
const personalMe: MeResult = {
  ...me,
  organization: { ...me.organization!, name: 'Anna Nowak', isPersonal: true },
};
vi.mock('../../../lib/api/account', () => ({
  getMe: async () => (personal ? personalMe : me),
  changePassword: async () => undefined,
}));
// The country picker reads the dictionary provider the root layout mounts; its own copy is not this area's.
vi.mock('../../../lib/dictionary/pickers/CountryPicker', () => ({ CountryPicker: () => null }));
vi.mock('../../../lib/api/auth', () => ({ logoutCustomer: async () => undefined }));
vi.mock('../../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => null }));
// `specs/179-rfq-and-customer-notifications/` — the sidebar's *Notifications* entry; nothing unread.
vi.mock('../../../lib/api/customer-notifications', () => ({ getUnreadNotificationCount: async () => 0 }));
// `specs/215-product-reviews/` — the sidebar's *E-mail consents* entry: a module asks for one.
vi.mock('../../../lib/api/communication-consents', () => ({ getOwnConsents: async () => ({ consents: [], offered: true }) }));
// `specs/182-related-payers/` FR-002 — the capability on for the channel: *Payers* and *Orders we pay for*.
vi.mock('../../../lib/api/related-payers', () => ({ getRelatedPayersAvailability: async () => true }));
vi.mock('../../../lib/api/pwa-server', () => ({
  fetchPwaConfig: async () => ({ pushEnabled: false }),
  getPushPreferences: async () => null,
  updatePushPreferences: async () => undefined,
}));
// `specs/191-membership-join-requests/` — the members read with its join-request count, through
// the organization mock's `listMembers`; no request waits and none was decided.
vi.mock('../../../lib/api/join-requests', () => ({
  listMembersWithJoinRequestCount: async (...args: unknown[]) => ({
    members: await (
      (await import('../../../lib/api/organization')) as unknown as { listMembers: (...a: unknown[]) => Promise<unknown[]> }
    ).listMembers(...args),
    pendingJoinRequestCount: 0,
  }),
  listCompanyJoinRequests: async () => ({ data: [], meta: { page: 1, pageSize: 1, total: 0 } }),
  getMyJoinRequest: async () => null,
}));
vi.mock('../../../lib/api/organization', () => ({
  listAddresses: async () => [address, { ...address, id: 'a2', kind: 'delivery', isDefault: false }],
  createAddress: async () => undefined,
  updateAddress: async () => undefined,
  deleteAddress: async () => undefined,
  listMembers: async () => [
    {
      id: 'acc-2',
      firstName: 'Jan',
      lastName: 'Kowalski',
      email: 'jan@example.com',
      organizationRole: { id: '00000000-0000-4000-8000-0000000000b1', kind: 'member', name: locale === 'pl-PL' ? 'Członek' : 'Member' },
    },
  ],
  listRoles: async () => [
    { id: '00000000-0000-4000-8000-0000000000a1', kind: 'administrator', name: 'Administrator', permissions: [] },
    { id: '00000000-0000-4000-8000-0000000000b1', kind: 'member', name: locale === 'pl-PL' ? 'Członek' : 'Member', permissions: [] },
  ],
  getMyRole: async () => {
    ownRoleReads++;
    if (ownRoleFails) throw new Error('own role read failed');
    return {
      role: { id: '00000000-0000-4000-8000-0000000000a1', kind: 'administrator', name: 'Administrator' },
      permissions: ownPermissions,
    };
  },
  listPendingInvitations: async () => [
    {
      id: 'inv-1',
      organizationId: 'org-1',
      email: 'ola@example.com',
      organizationRole: { id: '00000000-0000-4000-8000-0000000000a1', kind: 'administrator', name: 'Administrator' },
      invitedByCustomerAccountId: null,
      expiresAt: '2026-11-10T00:00:00.000Z',
      createdAt: '2026-11-01T00:00:00.000Z',
    },
  ],
  inviteMember: async () => undefined,
  changeMemberRole: async () => undefined,
  removeMember: async () => undefined,
  revokeInvitation: async () => undefined,
}));
vi.mock('../../../lib/api/cart-approval-limit', () => ({ getCartApprovalLimit: async () => null }));
vi.mock('../../../lib/api/cart', () => ({
  listOrganizationCarts: async () => ({
    data: [
      {
        id: 'c1',
        ownerCustomerAccountId: 'acc-2',
        ownerDisplayName: 'Jan Kowalski',
        ownerEmail: 'jan@acme.example',
        orderId: null,
        status: 'active',
        approvalStatus: 'pending',
        itemCount: 3,
        total: { amount: 100, currency: 'EUR' },
        lastActivityAt: '2026-11-01T00:00:00.000Z',
        submittedForApprovalAt: null,
      },
    ],
    meta: { page: 1, pageSize: 20, totalCount: 1 },
  }),
}));
vi.mock('../../../lib/api/methods', () => ({
  listPaymentMethods: async () => [],
  listDeliveryMethods: async () => [],
}));
vi.mock('../../../lib/api/quick-order', () => ({
  getQuickOrderPreference: async () => null,
  upsertQuickOrderPreference: async () => undefined,
}));
vi.mock('../../../lib/api/newsletter', () => ({
  getSelfNewsletter: async () => ({ subscribed: true, tags: [{ name: 'B2B' }], canManage: true }),
  selfSubscribeNewsletter: async () => undefined,
  selfUnsubscribeNewsletter: async () => undefined,
}));

async function render(element: unknown): Promise<string> {
  return visibleText(renderToString(<>{(await element) as React.ReactNode}</>));
}

/** Render a page in English and in Polish. */
async function both(page: () => unknown): Promise<{ en: string; pl: string }> {
  locale = 'en-US';
  const en = await render(page());
  locale = 'pl-PL';
  const pl = await render(page());
  return { en, pl };
}

describe('account shell — the shop language (issue #85)', () => {
  it('renders the sidebar in both languages', async () => {
    const { default: Layout } = await import('../../../app/(account)/layout');
    const { en, pl } = await both(() => Layout({ children: null }));
    // The links sit side by side with no text between them.
    // A company member's one address entry is the Organization's (spec 173, OD-11).
    // `specs/182-related-payers/` FR-070, FR-047 — an Administrator with the module present sees
    // *Orders we pay for* and *Payers* beside the orders.
    expect(en).toContain('ProfileNotificationsChange passwordNewsletterE-mail consentsOrdersOrders we pay forPayersReturnsMy reviewsQuote requestsShopping lists');
    expect(en).toContain('OrganizationOrganization addressesMembersRolesCarts to approve (1)');
    expect(en).not.toMatch(POLISH_DIACRITIC);
    expect(pl).toContain(
      'ProfilPowiadomieniaZmień hasłoNewsletterZgody na e-maileZamówieniaZamówienia, za które płacimyPłatnicyZwrotyMoje opinieZapytania ofertoweListy zakupów',
    );
    // Issue #359 — the ordering preferences, beside the quick order they serve.
    expect(en).toContain('Quick orderOrdering preferences');
    expect(pl).toContain('Szybkie zamówienieUstawienia zamówień');
    expect(pl).toContain('OrganizacjaAdresy organizacjiCzłonkowieRoleKoszyki do akceptacji (1)');
    expect(en).toContain('Sign out');
    expect(pl).toContain('Wyloguj się');
  });

  it('renders the profile, with the role and the two-factor state as words', async () => {
    ownPermissions = [
      { code: 'carts.create', label: 'Create and edit carts', description: 'Add products to a cart.' },
      { code: 'carts.approve', label: "Approve and reject colleagues' carts", description: 'Answer carts sent for approval.' },
    ];
    const { default: Page } = await import('../../../app/(account)/account/page');
    const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({}) }));
    expect(en).toContain('Your profile');
    expect(en).toContain('Role Administrator');
    expect(en).toContain('What your role allows');
    expect(en).toContain('Create and edit carts — Add products to a cart.');
    expect(en).toContain("Approve and reject colleagues' carts — Answer carts sent for approval.");
    expect(en).toContain('Two-step verification Disabled');
    expect(en).toContain('(verified)');
    expect(en).not.toMatch(POLISH_DIACRITIC);
    expect(pl).toContain('Twój profil');
    expect(pl).toContain('Rola Administrator');
    expect(pl).toContain('Na co pozwala Twoja rola');
    expect(pl).toContain('Weryfikacja dwuetapowa Wyłączone');
    expect(pl).toContain('(zweryfikowany)');
  });

  it('says so when the role allows none of the organization’s actions (FR-058)', async () => {
    ownPermissions = [];
    const { default: Page } = await import('../../../app/(account)/account/page');
    const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({}) }));
    expect(en).toContain('Your role does not allow any of the actions an organization can grant.');
    expect(pl).toContain('Twoja rola nie pozwala na żadne z działań, które organizacja może przyznać.');
  });

  it('shows a personal Organization’s member no role and no list, and does not read it (owner ruling, PR #715)', async () => {
    ownPermissions = [{ code: 'carts.create', label: 'Create and edit carts', description: 'Add products to a cart.' }];
    ownRoleReads = 0;
    me.organization!.isPersonal = true;
    try {
      const { default: Page } = await import('../../../app/(account)/account/page');
      const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({}) }));
      expect(en).toContain('Your profile');
      expect(en).not.toContain('Role Administrator');
      expect(en).not.toContain('What your role allows');
      expect(en).not.toContain('Create and edit carts');
      expect(pl).not.toContain('Na co pozwala Twoja rola');
      expect(ownRoleReads).toBe(0);
    } finally {
      me.organization!.isPersonal = false;
    }
  });

  describe('the role row opens what the role allows in a dialog (issue #801)', () => {
    async function rawProfile(lang: string): Promise<string> {
      locale = lang;
      const { default: Page } = await import('../../../app/(account)/account/page');
      return renderToString(<>{(await Page({ searchParams: Promise.resolve({}) })) as React.ReactNode}</>);
    }
    /** The markup of the one `<dialog>` the page renders, or null. */
    function dialogOf(html: string): string | null {
      return /<dialog\b[\s\S]*?<\/dialog>/.exec(html)?.[0] ?? null;
    }
    /** The page's markup with its dialog cut out: what the body shows unopened. */
    function bodyOf(html: string): string {
      return html.replace(/<dialog\b[\s\S]*?<\/dialog>/, '');
    }
    /** The profile summary's role row. */
    function roleRowOf(html: string): string | null {
      return /<tr><th scope="row">(?:Role|Rola)<\/th>[\s\S]*?<\/tr>/.exec(bodyOf(html))?.[0] ?? null;
    }

    it('names the role in the summary, with a "What your role allows" trigger beside it', async () => {
      ownPermissions = [{ code: 'carts.create', label: 'Create and edit carts', description: 'Add products to a cart.' }];
      const en = await rawProfile('en-US');
      const row = roleRowOf(en);
      expect(row).not.toBeNull();
      expect(visibleText(row!)).toBe('Role Administrator What your role allows');
      expect(row).toMatch(/<button type="button"[^>]*aria-haspopup="dialog"/);
      const pl = await rawProfile('pl-PL');
      expect(visibleText(roleRowOf(pl)!)).toBe('Rola Administrator Na co pozwala Twoja rola');
    });

    it('renders the permissions on the server inside the dialog, and no longer in the page body', async () => {
      ownPermissions = [
        { code: 'carts.create', label: 'Create and edit carts', description: 'Add products to a cart.' },
        { code: 'carts.approve', label: "Approve and reject colleagues' carts", description: 'Answer carts sent for approval.' },
      ];
      const html = await rawProfile('en-US');
      const dialog = dialogOf(html);
      expect(dialog).not.toBeNull();
      expect(visibleText(dialog!)).toContain('Create and edit carts — Add products to a cart.');
      expect(visibleText(dialog!)).toContain("Approve and reject colleagues' carts — Answer carts sent for approval.");
      // Closed on first paint: the list is in the HTML, not on screen.
      expect(dialog).not.toMatch(/<dialog\b[^>]*\sopen/);
      const body = bodyOf(html);
      expect(body).not.toContain('role-allows-heading');
      expect(body).not.toContain('<section');
      expect(body).not.toContain('Create and edit carts');
    });

    it('says so inside the dialog when the role allows nothing', async () => {
      ownPermissions = [];
      const html = await rawProfile('pl-PL');
      expect(visibleText(dialogOf(html)!)).toContain(
        'Twoja rola nie pozwala na żadne z działań, które organizacja może przyznać.',
      );
    });

    it('gives the dialog a labelled title, a named close button and a trigger that controls it', async () => {
      ownPermissions = [{ code: 'carts.create', label: 'Create and edit carts', description: 'Add products to a cart.' }];
      for (const [lang, title, close] of [
        ['en-US', 'What your role allows', 'Close'],
        ['pl-PL', 'Na co pozwala Twoja rola', 'Zamknij'],
      ] as const) {
        const html = await rawProfile(lang);
        const dialog = dialogOf(html)!;
        const dialogId = /<dialog\b[^>]*\sid="([^"]+)"/.exec(dialog)?.[1];
        const labelledBy = /<dialog\b[^>]*\saria-labelledby="([^"]+)"/.exec(dialog)?.[1];
        expect(dialogId).toBeTruthy();
        expect(labelledBy).toBeTruthy();
        const titleMatch = new RegExp(`<h2[^>]*\\sid="${labelledBy}"[^>]*>([\\s\\S]*?)</h2>`).exec(dialog);
        expect(visibleText(titleMatch?.[1] ?? '')).toBe(title);
        expect(dialog).toMatch(new RegExp(`<button type="button"[^>]*aria-label="${close}"`));
        const trigger = /<button type="button"[^>]*aria-haspopup="dialog"[^>]*>/.exec(bodyOf(html))?.[0] ?? '';
        expect(trigger).toContain(`aria-controls="${dialogId}"`);
      }
    });

    it('keeps the role row but offers no dialog when the role’s permissions cannot be read', async () => {
      ownPermissions = [{ code: 'carts.create', label: 'Create and edit carts', description: 'Add products to a cart.' }];
      ownRoleFails = true;
      try {
        const html = await rawProfile('en-US');
        expect(visibleText(roleRowOf(html)!)).toBe('Role Administrator');
        expect(dialogOf(html)).toBeNull();
        expect(html).not.toContain('aria-haspopup');
      } finally {
        ownRoleFails = false;
      }
    });

    it('shows a personal Organization’s member neither the role row, the trigger nor the dialog', async () => {
      ownPermissions = [{ code: 'carts.create', label: 'Create and edit carts', description: 'Add products to a cart.' }];
      me.organization!.isPersonal = true;
      ownRoleReads = 0;
      try {
        for (const lang of ['en-US', 'pl-PL']) {
          const html = await rawProfile(lang);
          expect(roleRowOf(html)).toBeNull();
          expect(dialogOf(html)).toBeNull();
          expect(html).not.toContain('aria-haspopup');
          expect(html).not.toContain('Administrator');
        }
        expect(ownRoleReads).toBe(0);
      } finally {
        me.organization!.isPersonal = false;
      }
    });
  });

  it('renders the password page in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/account/password/page');
    const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({ status: 'updated' }) }));
    expect(en).toContain('Your password has been updated.');
    expect(en).toContain('New password (at least 12 characters)');
    expect(en).toContain('Update password');
    expect(pl).toContain('Hasło zostało zmienione.');
    expect(pl).toContain('Nowe hasło (co najmniej 12 znaków)');
    expect(pl).toContain('Zmień hasło');
  });

  it('renders the ordering preferences in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/preferences/page');
    const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({ saved: '1' }) }));
    expect(en).toContain('Default ordering preferences');
    expect(en).toContain('Preferences saved.');
    // Issue #359 — the organization has no defaults, and the empty choice says so.
    expect(en).toContain('Default payment method No organization default');
    expect(en).not.toMatch(POLISH_DIACRITIC);
    expect(pl).toContain('Domyślne ustawienia zamówień');
    expect(pl).toContain('Ustawienia zostały zapisane.');
    expect(pl).toContain('Domyślna metoda płatności Brak ustawienia organizacji');
  });

  it('renders the newsletter page in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/newsletter/page');
    const { en, pl } = await both(() => Page());
    expect(en).toContain('You are subscribed to our newsletter.');
    expect(en).toContain('Tags: B2B');
    expect(en).toContain('Unsubscribe');
    expect(pl).toContain('Subskrybujesz nasz newsletter.');
    expect(pl).toContain('Tagi: B2B');
    expect(pl).toContain('Wypisz się');
  });
});

describe('address books — the shop language (issue #85)', () => {
  it('renders my addresses — the personal Organization’s one book — with the address type as a word', async () => {
    personal = true;
    try {
      const { default: Page } = await import('../../../app/(account)/addresses/page');
      const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({ status: 'default' }) }));
      expect(en).toContain('My addresses');
      expect(en).toContain('Default address updated.');
      expect(en).toContain('Type Recipient Address Default');
      expect(en).toContain('Billing Acme');
      expect(en).toContain('Delivery Acme');
      // One list: no shared "Organization addresses" section (spec 173, FR-001).
      expect(en).not.toContain('Organization addresses');
      expect(en).toContain('Make this the default address of its type');
      expect(en).not.toMatch(POLISH_DIACRITIC);
      expect(pl).toContain('Moje adresy');
      expect(pl).toContain('Zmieniono adres domyślny.');
      expect(pl).toContain('Rodzaj Odbiorca Adres Domyślny');
      expect(pl).toContain('Do faktury Acme');
      expect(pl).toContain('Do dostawy Acme');
      expect(pl).not.toContain('Adresy organizacji');
      expect(pl).toContain('Telefon (opcjonalnie)');
    } finally {
      personal = false;
    }
  });

  it('renders the organization addresses in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/organization/addresses/page');
    const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({ status: 'created' }) }));
    expect(en).toContain('Address added.');
    expect(en).toContain('Billing Acme');
    expect(en).toContain('Make default');
    expect(en).toContain('Add address');
    expect(pl).toContain('Adres został dodany.');
    expect(pl).toContain('Ustaw jako domyślny');
    expect(pl).toContain('Dodaj adres');
  });
});

describe('organization pages — the shop language (issue #85)', () => {
  it('renders the summary, with the statuses as words', async () => {
    const { default: Page } = await import('../../../app/(account)/organization/page');
    const { en, pl } = await both(() => Page());
    expect(en).toContain('Tax ID 1234567890');
    expect(en).toContain('Status Active');
    expect(en).toContain('VAT status VAT payer');
    expect(en).toContain('Registered address');
    expect(pl).toContain('NIP 1234567890');
    expect(pl).toContain('Status Aktywna');
    expect(pl).toContain('Status VAT Czynny podatnik VAT');
    expect(pl).toContain('Adres siedziby');
  });

  it('renders the members in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/organization/members/page');
    const { en, pl } = await both(() =>
      Page({ searchParams: Promise.resolve({ status: 'invited', email: 'ola@example.com' }) }),
    );
    expect(en).toContain('Invitation sent.');
    expect(en).toContain('Name Email Role Actions');
    expect(en).toContain('Pending invitations');
    expect(en).toContain('Send invitation');
    expect(en).not.toMatch(POLISH_DIACRITIC);
    expect(pl).toContain('Zaproszenie zostało wysłane.');
    expect(pl).toContain('Imię i nazwisko E-mail Rola Działania');
    expect(pl).toContain('Członek');
    expect(pl).toContain('Oczekujące zaproszenia');
    expect(pl).toContain('Wyślij zaproszenie');
  });

  it('renders the organization carts, with the statuses as words', async () => {
    const { default: Page } = await import('../../../app/(account)/organization/carts/page');
    const { en, pl } = await both(() => Page({ searchParams: Promise.resolve({}) }));
    expect(en).toContain('Every cart in the Acme organization');
    expect(en).toContain('Owner Status Approval Items Total Last activity Submitted Cart');
    expect(en).toContain('All carts');
    expect(en).toContain('Active Awaiting approval');
    expect(en).not.toMatch(POLISH_DIACRITIC);
    expect(pl).toContain('Wszystkie koszyki organizacji Acme');
    expect(pl).toContain('Aktywny Oczekuje na akceptację');
    expect(pl).toContain('Oczekujące na akceptację');
  });
});

describe('credit-limit widget — the shop language (issue #85)', () => {
  const limit = (reservations: number): CreditLimitView => ({
    organizationId: 'org-1',
    grantedAmount: 1000,
    availableAmount: 400,
    currency: 'EUR',
    grantedAt: '2026-01-01T00:00:00.000Z',
    activeReservationCount: reservations,
    activeReservations: Array.from({ length: reservations }, (_, i) => ({
      orderId: `order-${i}-0000`,
      amount: 600 / reservations,
      createdAt: '2026-10-01T00:00:00.000Z',
    })) as CreditLimitView['activeReservations'],
  });

  it('counts the reserving orders in English', () => {
    const one = visibleText(renderToString(<CreditLimitWidget timeZone="Europe/Warsaw" limit={limit(1)} locale="en-US" />));
    expect(one).toContain('Credit limit');
    expect(one).toContain('€400.00 available of €1,000.00');
    expect(one).toContain('€600.00 reserved across 1 order');
    expect(one).not.toContain('order(s)');
    const three = visibleText(renderToString(<CreditLimitWidget timeZone="Europe/Warsaw" limit={limit(3)} locale="en-US" showReservations />));
    expect(three).toContain('€600.00 reserved across 3 orders');
    expect(three).toContain('Order Reserved Since');
  });

  it('lists only the reservations the API returned, and counts the Organization’s (issue #748)', () => {
    const own: CreditLimitView = {
      ...limit(3),
      activeReservations: [
        { orderId: 'aaaaaaaa-0000-4000-8000-000000000001', amount: 200, createdAt: '2026-10-01T00:00:00.000Z' },
      ],
    };
    const text = visibleText(renderToString(<CreditLimitWidget timeZone="Europe/Warsaw" limit={own} locale="en-US" showReservations />));
    expect(text).toContain('€600.00 reserved across 3 orders');
    expect(text).toContain('aaaaaaaa');
    expect(text).toContain('€200.00');
    expect(text).not.toContain('order-0');
    expect(text).not.toContain('order-1');
    expect(text).not.toContain('order-2');
  });

  it('shows each reservation’s order number, linked to the order (issue #661)', () => {
    const view: CreditLimitView = {
      ...limit(1),
      activeReservations: [
        {
          orderId: 'aaaaaaaa-0000-4000-8000-000000000001',
          orderBusinessId: 'ORD-2001-2026',
          amount: 200,
          createdAt: '2026-10-01T00:00:00.000Z',
        },
      ],
    };
    const html = renderToString(<CreditLimitWidget timeZone="Europe/Warsaw" limit={view} locale="en-US" showReservations />);
    expect(html).toMatch(
      /<a[^>]*href="\/orders\/aaaaaaaa-0000-4000-8000-000000000001"[^>]*>ORD-2001-2026<\/a>/,
    );
    expect(visibleText(html)).not.toContain('aaaaaaaa');
    // A storefront link inherits the text colour; the account tables' shared
    // link class is what marks it as one (issue #1178).
    expect(html).toMatch(/<a[^>]*class="b2b-account__link"[^>]*>ORD-2001-2026/);
  });

  it('falls back to a linked short id when the API sent no number', () => {
    const view: CreditLimitView = {
      ...limit(1),
      activeReservations: [
        { orderId: 'bbbbbbbb-0000-4000-8000-000000000002', orderBusinessId: null, amount: 200, createdAt: '2026-10-01T00:00:00.000Z' },
      ],
    };
    const html = renderToString(<CreditLimitWidget timeZone="Europe/Warsaw" limit={view} locale="en-US" showReservations />);
    expect(html).toMatch(/<a[^>]*href="\/orders\/bbbbbbbb-0000-4000-8000-000000000002"[^>]*>bbbbbbbb<\/a>/);
  });

  it('counts the reserving orders in Polish, in its plural forms', () => {
    const one = visibleText(renderToString(<CreditLimitWidget timeZone="Europe/Warsaw" limit={limit(1)} locale="pl-PL" />));
    expect(one).toContain('Limit kredytowy');
    expect(one).toMatch(/Dostępne 400,00\s€ z 1000,00\s€/);
    expect(one).toMatch(/W 1 zamówieniu zarezerwowano 600,00\s€/);
    const five = visibleText(renderToString(<CreditLimitWidget timeZone="Europe/Warsaw" limit={limit(5)} locale="pl-PL" showReservations />));
    expect(five).toMatch(/W 5 zamówieniach zarezerwowano 600,00\s€/);
    expect(five).toContain('Zamówienie Zarezerwowano Od');
  });
});
