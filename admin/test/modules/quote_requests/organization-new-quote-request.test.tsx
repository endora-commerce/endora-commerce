import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * *New quote request* on an Organization's Sales tab
 * (`specs/207-new-quote-entry-points/`, User Story 2; FR-011 – FR-013,
 * FR-015, FR-016, FR-018 – FR-022; `contracts/entry-points.md` §4).
 *
 * `quote_requests` contributes a panel to `organization.detail.sales`, gated
 * `rfqs:handle`. It opens the create screen with this Organization as the
 * branch and the way back to the Sales tab, carrying no origin; on return it
 * says the Quote Request was created, with its number when it can be read.
 * `organizations` offers the Sales tab while any contribution has something to
 * show, so this panel alone is enough — with `crm` and `projects` absent.
 *
 * The real `OrganizationDetail` is rendered, over the shipped bundles.
 */

installOffsetParentShim();

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn().mockResolvedValue({ data: {} }),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { withReturnTo } = await import('@endora-commerce/admin-kit/lib');
const { OrganizationDetail } = await import(
  '../../../../packages/modules/organizations/src/admin/pages/OrganizationDetail'
);
const quoteRequests = await import('@endora-commerce/mod-quote-requests/admin');
const { manifest } = await import('@endora-commerce/mod-quote-requests');
const { manifest: organizationsManifest } = await import('@endora-commerce/mod-organizations');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const quoteEn = read('../packages/modules/quote_requests/i18n/en.json');
const quotePl = read('../packages/modules/quote_requests/i18n/pl.json');
const orgEn = read('../packages/modules/organizations/i18n/en.json');
const orgPl = read('../packages/modules/organizations/i18n/pl.json');
const coreEn = read('../packages/modules/_i18n/i18n/en.json');
const corePl = read('../packages/modules/_i18n/i18n/pl.json');

function sentence(bundle: Record<string, string>, key: string, params: Record<string, string> = {}): string {
  const template = bundle[key];
  if (template === undefined) throw new Error(`the shipped bundle has no key "${key}"`);
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => params[name] ?? whole);
}
const en = (key: string, params?: Record<string, string>): string => sentence(quoteEn, key, params);
const T = (key: string): string => sentence(orgEn, key);

const ORG_ID = '00000000-0000-4000-8000-000000020701';
const ORG_URL = `/api/v1/admin/organizations/${ORG_ID}`;
const NEW_QUOTE_ID = '00000000-0000-4000-8000-0000000207c9';
const QUOTE_URL = `/api/v1/admin/quote-requests/${NEW_QUOTE_ID}`;
const RETURN_HERE = `/organizations/${ORG_ID}?tab=sales&quoteRequestCreated=1`;

const KEYS = [
  'organizationSales.title',
  'organizationSales.description',
  'organizationSales.create',
  'organizationSales.created',
  'organizationSales.createdNoNumber',
  'organizationSales.open',
];

/** A reader who sees the organization and creates quote requests — and may not assign sales reps. */
const HANDLER = ['customers:read', 'rfqs:handle'];
/** `quote_requests` present, `crm` and `projects` not. */
const QUOTES_ONLY = ['organizations', 'quote_requests'];

const REGISTRY = [{ moduleId: 'quote_requests', contributions: quoteRequests.contributions }];

function company(): Record<string, unknown> {
  return {
    id: ORG_ID,
    name: 'Acme',
    legalName: null,
    taxId: 'PL1234567890',
    status: 'active',
    vatStatus: 'vat_payer',
    isPersonal: false,
    registeredAddress: { street: 'ul. Długa 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
    orderConfirmationEmails: [],
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    customFieldValues: {},
    parentId: null,
    members: [],
    version: 1,
    updatedAt: '2026-05-01T09:00:00.000Z',
  };
}

let quoteRead: () => Promise<unknown>;

beforeEach(() => {
  quoteRead = async () => ({ data: { id: NEW_QUOTE_ID, businessId: 'Q-000207' } });
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url === ORG_URL) return { data: company() };
    if (url === QUOTE_URL) return quoteRead();
    if (url === `${ORG_URL}/restrictions`) {
      return { data: { organizationId: ORG_ID, paymentMethodIds: [], deliveryMethodIds: [], warehouseIds: [], version: 1 } };
    }
    if (url.startsWith('/api/v1/admin/warehouses')) return { items: [] };
    const channels = organizationSalesChannelsAnswer(url);
    if (channels) return channels;
    return { data: [], items: [], meta: { total: 0, page: 1, pageSize: 20 } };
  });
});
afterEach(() => cleanup());

function renderDetail(
  options: {
    search?: string;
    state?: unknown;
    permissions?: readonly string[];
    present?: readonly string[];
    language?: 'en' | 'pl';
  } = {},
): HTMLElement {
  const search = options.search ?? '?tab=sales';
  const language = options.language ?? 'en';
  const { container } = renderWithSession(
    <MemoryRouter
      initialEntries={[
        options.state === undefined
          ? `/organizations/${ORG_ID}${search}`
          : { pathname: `/organizations/${ORG_ID}`, search, state: options.state },
      ]}
    >
      <Routes>
        <Route path="/organizations/:id" element={<OrganizationDetail />} />
      </Routes>
    </MemoryRouter>,
    {
      session: adminSession({ permissions: [...(options.permissions ?? HANDLER)] }),
      presence: modulePresence({ present: [...(options.present ?? QUOTES_ONLY)] }),
      contributions: REGISTRY,
      bundle:
        language === 'pl'
          ? { core: corePl, organizations: orgPl, quote_requests: quotePl }
          : { core: coreEn, organizations: orgEn, quote_requests: quoteEn },
    },
  );
  return container;
}

async function tabNames(): Promise<string[]> {
  const list = await screen.findByRole('tablist', { name: T('detail.tabs.label') });
  return within(list)
    .getAllByRole('tab')
    .map((tab) => tab.textContent?.trim() ?? '');
}

const panel = async (): Promise<HTMLElement> =>
  (await screen.findByRole('heading', { name: en('organizationSales.title') })).closest('section') as HTMLElement;

const quoteReads = (): number => getSpy.mock.calls.filter(([url]) => url === QUOTE_URL).length;

describe('the contribution (FR-012)', () => {
  it('is declared on organization.detail.sales at weight 500, on rfqs:handle, behind a dynamic import', () => {
    const zone = (quoteRequests.contributions.zones ?? []).find((entry) => entry.zone === 'organization.detail.sales');
    expect(zone).toBeDefined();
    expect(zone?.weight).toBe(500);
    expect(zone?.requiredPermission).toBe('rfqs:handle');
    expect(zone?.match).toBeUndefined();
    expect(typeof zone?.component).toBe('function');
  });
});

describe('New quote request on the Sales tab (FR-011, FR-012)', () => {
  it('opens the create screen with this Organization as the branch and the way back here, and no origin', async () => {
    renderDetail();
    const section = await panel();
    const action = within(section).getByRole('link', { name: en('organizationSales.create') });
    const [path, query = ''] = (action.getAttribute('href') ?? '').split('?');
    const params = new URLSearchParams(query);
    expect(path).toBe('/quote-requests/new');
    expect(params.get('organizationId')).toBe(ORG_ID);
    expect(params.get('returnTo')).toBe(RETURN_HERE);
    expect(params.has('originType')).toBe(false);
    expect(params.has('originId')).toBe(false);
  });

  it('offers the Sales tab when it is the tab’s only contribution — crm and projects absent, no sales-rep code', async () => {
    renderDetail({ search: '' });
    expect(await tabNames()).toContain(T('detail.tabs.sales'));
  });

  it('is not shown without rfqs:handle, and with nothing else the Sales tab is not offered', async () => {
    renderDetail({ permissions: ['customers:read'], search: '' });
    expect(await tabNames()).not.toContain(T('detail.tabs.sales'));
    expect(screen.queryByRole('link', { name: en('organizationSales.create') })).toBeNull();
  });
});

describe('the action looks like the other create actions (IX)', () => {
  it('is an outline button with a plus icon, as on a Project', async () => {
    renderDetail();
    const section = await panel();
    const action = within(section).getByRole('link', { name: en('organizationSales.create') });
    expect(action.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    // The kit's outline variant at size sm — the classes `Button` gives it.
    const { buttonVariants } = await import('@endora-commerce/admin-kit/ui');
    const { cn } = await import('@endora-commerce/admin-kit/lib');
    expect(action.className).toBe(cn(buttonVariants({ variant: 'outline', size: 'sm', className: 'min-h-11 sm:min-h-9' })));
  });
});

describe('quote_requests off (FR-015, FR-019)', () => {
  it('shows no panel, fetches nothing of quote_requests, and offers no Sales tab', async () => {
    renderDetail({ present: ['organizations'], search: '' });
    expect(await tabNames()).not.toContain(T('detail.tabs.sales'));
    expect(screen.queryByRole('heading', { name: en('organizationSales.title') })).toBeNull();
    expect(getSpy.mock.calls.some(([url]) => String(url).startsWith('/api/v1/admin/quote-requests'))).toBe(false);
  });

  it('restores the panel and the tab when it is back', async () => {
    renderDetail();
    expect(await tabNames()).toContain(T('detail.tabs.sales'));
    expect(await panel()).toBeInTheDocument();
  });
});

describe('coming back from the create screen (FR-013)', () => {
  const arrival = { search: '?tab=sales&quoteRequestCreated=1', state: { createdDocument: { id: NEW_QUOTE_ID } } };

  it('says the Quote Request was created, naming its number, with a way to open it', async () => {
    renderDetail(arrival);
    const section = await panel();
    expect(await within(section).findByText(en('organizationSales.created', { number: 'Q-000207' }))).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: en('organizationSales.open') })).toHaveAttribute(
      'href',
      withReturnTo(`/quote-requests/${NEW_QUOTE_ID}`, RETURN_HERE),
    );
  });

  it('says it was created without a number when the number cannot be read', async () => {
    quoteRead = async () => {
      throw new Error('offline');
    };
    renderDetail(arrival);
    const section = await panel();
    expect(await within(section).findByText(en('organizationSales.createdNoNumber'))).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: en('organizationSales.open') })).toBeInTheDocument();
  });

  it('says nothing, and reads nothing, without the marker', async () => {
    renderDetail({ state: arrival.state });
    const section = await panel();
    expect(within(section).queryByRole('link', { name: en('organizationSales.open') })).toBeNull();
    expect(quoteReads()).toBe(0);
  });

  it('keeps its status region mounted and empty on an ordinary visit, taking no room', async () => {
    renderDetail();
    const section = await panel();
    const region = section.querySelector<HTMLElement>('[role="status"]');
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
    // Empty, the region is visually hidden but still mounted: the section
    // draws no blank band under its description (jsdom has no layout, so the
    // rule that does it is what is held here).
    expect(region?.className).toContain('empty:sr-only');
  });

  it('ignores a created id that is not a UUID: no read, no notice, no link built from it (security I-3)', async () => {
    const container = renderDetail({ search: arrival.search, state: { createdDocument: { id: '../../admin-users/x' } } });
    const section = await panel();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(getSpy.mock.calls.some(([url]) => String(url).startsWith('/api/v1/admin/quote-requests'))).toBe(false);
    expect(within(section).queryByRole('link', { name: en('organizationSales.open') })).toBeNull();
    expect(container.querySelector('a[href*="admin-users"]')).toBeNull();
  });

  it('has no axe violations with the notice showing', async () => {
    const container = renderDetail(arrival);
    const section = await panel();
    await within(section).findByText(en('organizationSales.created', { number: 'Q-000207' }));
    await expectNoAxeViolations(container);
  });
});

describe('language (FR-021)', () => {
  it('ships every key in English and Polish, the Polish translated', () => {
    for (const key of KEYS) {
      expect(quoteEn[key], `en:${key}`).toBeTruthy();
      expect(quotePl[key], `pl:${key}`).toBeTruthy();
      expect(quotePl[key], `pl:${key}`).not.toBe(quoteEn[key]);
    }
    expect(quoteEn['organizationSales.created']).toContain('{number}');
    expect(quotePl['organizationSales.created']).toContain('{number}');
  });

  it('renders the panel in Polish', async () => {
    renderDetail({ language: 'pl' });
    const polish = sentence(quotePl, 'organizationSales.create');
    expect(polish).not.toBe(en('organizationSales.create'));
    expect(await screen.findByRole('link', { name: polish })).toBeInTheDocument();
  });
});

describe('the host and the module’s declarations (FR-018, FR-020, FR-022)', () => {
  it('the host, organizations, cannot be switched off — the panel always has a screen to sit on', () => {
    expect(organizationsManifest.activation).toEqual(expect.objectContaining({ nonDeactivatable: true }));
  });

  it('declares no permission code of its own: the module’s are rfqs:handle, rfqs:read (issue #3238) and rfqs:see_all (spec 222)', () => {
    expect(manifest.permissions?.map((permission) => permission.code)).toEqual(['rfqs:handle', 'rfqs:read', 'rfqs:see_all']);
  });

  it('declares the palette actions it declared before this feature, and the panel asks for a declared code', () => {
    expect(manifest.actions?.map((action) => action.id)).toEqual(['open-rfq-inbox']);
    const zone = (quoteRequests.contributions.zones ?? []).find((entry) => entry.zone === 'organization.detail.sales');
    expect(manifest.permissions?.map((permission) => permission.code)).toContain(zone?.requiredPermission);
  });

  it('waits for nothing it does not need: the panel is the only thing asked of quote_requests on an ordinary visit', async () => {
    renderDetail();
    await panel();
    await waitFor(() =>
      expect(getSpy.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/admin/quote-requests'))).toEqual([]),
    );
  });
});
