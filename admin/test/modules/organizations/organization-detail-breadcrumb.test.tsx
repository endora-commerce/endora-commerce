import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { BreadcrumbTrailContext, type PageCrumbTrail } from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';
import { setMobileViewport } from '../../setup';

/**
 * Issue #2629 — the organization detail screen names the organization in the
 * breadcrumb through `useBreadcrumbTrail`: an empty label ("…") while it loads,
 * the organization's name once it has. The shell's rendering of the trail is
 * `admin/test/components/AppShell.breadcrumb-trail.test.tsx`'s; this file holds
 * what the screen hands it.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('../../../../packages/modules/organizations/src/admin/panels/VatValidationPanel', () => ({
  VatValidationPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/panels/ApplicablePriceListsPanel', () => ({
  ApplicablePriceListsPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/components/OrganizationSalesRepsTab', () => ({
  OrganizationSalesRepsTab: () => null,
}));

const { OrganizationDetail } = await import(
  '../../../../packages/modules/organizations/src/admin/pages/OrganizationDetail'
);

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const bundle = {
  core: read('../packages/modules/_i18n/i18n/en.json'),
  organizations: read('../packages/modules/organizations/i18n/en.json'),
};

const ORG_ID = '00000000-0000-4000-8000-0000000000a1';
const ORG_URL = `/api/v1/admin/organizations/${ORG_ID}`;

const ORG = {
  id: ORG_ID,
  name: 'Acme Sp. z o.o.',
  legalName: null,
  taxId: '1234567890',
  status: 'active',
  vatStatus: 'vat_payer',
  isPersonal: false,
  registeredAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  orderConfirmationEmails: [],
  fulfilmentStrategy: null,
  fulfilmentStrategyWarehouseOrder: null,
  customFieldValues: {},
  parentId: null,
  members: [],
  version: 1,
  updatedAt: '2026-05-01T09:00:00.000Z',
};

/** Every trail the screen set, in order — the shell's state reduced the same way. */
let trails: (PageCrumbTrail | null)[] = [];
let current: PageCrumbTrail | null = null;
const setTrail = (update: (now: PageCrumbTrail | null) => PageCrumbTrail | null): void => {
  current = update(current);
  trails.push(current);
};

function renderDetail(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/organizations/${ORG_ID}`]}>
        <BreadcrumbTrailContext.Provider value={setTrail}>
          <Routes>
            <Route path="/organizations/:id" element={<OrganizationDetail />} />
          </Routes>
        </BreadcrumbTrailContext.Provider>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['organizations'] }),
        contributions: [],
      },
    ),
    bundle,
  );
}

beforeEach(() => {
  setMobileViewport(false);
  trails = [];
  current = null;
  getSpy.mockReset();
  getSpy.mockImplementation(async (url: string) => {
    if (url === ORG_URL) return { data: { ...ORG } };
    if (url === `${ORG_URL}/restrictions`) {
      return { data: { organizationId: ORG_ID, paymentMethodIds: [], deliveryMethodIds: [], warehouseIds: [], version: 1 } };
    }
    const channels = organizationSalesChannelsAnswer(url);
    if (channels) return channels;
    return { data: [], items: [] };
  });
});

describe('organization detail — the breadcrumb names the organization (issue #2629)', () => {
  it('sets an empty crumb while loading, then the organization name on its path', async () => {
    renderDetail();
    expect(trails[0]?.crumbs).toEqual([{ label: '', href: null }]);
    await screen.findAllByText(ORG.name);
    await waitFor(() => expect(current?.crumbs).toEqual([{ label: ORG.name, href: null }]));
    expect(current?.pathname).toBe(`/organizations/${ORG_ID}`);
  });
});
