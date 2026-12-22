import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { BreadcrumbTrailContext, type PageCrumbTrail } from '@endora-commerce/admin-kit/components';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { OPPORTUNITY_ID, ORDER_STATUS_GRAPH, WORKFLOW, detail as opportunity } from './crm/crm-fixtures';
import { PROJECT_ID, detail as project } from './projects/projects-fixtures';

/**
 * A quote request, an Opportunity and a Project name themselves in the breadcrumb
 * (`specs/conventions/module-admin-surfaces.md`, Breadcrumbs): empty ("…") while the record
 * loads, its name afterwards. The shell's rendering of a trail is
 * `admin/test/components/AppShell.breadcrumb-trail.test.tsx`'s.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { RfqDetail } = await import('../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');
const { OpportunityDetail } = await import('../../../packages/modules/crm/src/admin/pages/OpportunityDetail');
const { ProjectDetail } = await import('../../../packages/modules/projects/src/admin/pages/ProjectDetail');

const read = (module: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8')) as Record<string, string>;
const bundle = { core: read('_i18n'), quote_requests: read('quote_requests'), crm: read('crm'), projects: read('projects') };

const RFQ_ID = '00000000-0000-4000-8000-0000000000d7';
const RFQ = {
  id: RFQ_ID,
  businessId: '1042',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  customerAccountId: '00000000-0000-4000-8000-0000000000c1',
  organization: null,
  customer: null,
  createdByAdminUserId: null,
  assignedAdminUserId: null,
  status: 'Pending',
  awaitingCustomerRevisionAcceptance: false,
  currentRevisionNumber: 1,
  headerNote: null,
  cancellationReason: null,
  customFieldValues: {},
  items: [],
  events: [],
  submittedAt: null,
  expiresAt: null,
  convertedOrderId: null,
  sharedWithCustomer: true,
  taxRate: 0,
  createdAt: '2026-12-16T10:00:00.000Z',
  updatedAt: '2026-12-16T10:00:00.000Z',
  version: 1,
};

const SCREENS: readonly { name: string; ui: ReactElement; pattern: string; path: string; url: string; record: unknown; label: string }[] = [
  {
    name: 'a quote request, by its number',
    ui: <RfqDetail />,
    pattern: '/quote-requests/:id',
    path: `/quote-requests/${RFQ_ID}`,
    url: `/api/v1/admin/quote-requests/${RFQ_ID}`,
    record: RFQ,
    label: bundle.core['rfq.detail.title']!.replace('{id}', '1042'),
  },
  {
    name: 'an Opportunity, by its title',
    ui: <OpportunityDetail />,
    pattern: '/crm/opportunities/:id',
    path: `/crm/opportunities/${OPPORTUNITY_ID}`,
    url: `/api/v1/admin/crm/opportunities/${OPPORTUNITY_ID}`,
    record: opportunity(),
    label: opportunity().title,
  },
  {
    name: 'a Project, by its title',
    ui: <ProjectDetail />,
    pattern: '/projects/:id',
    path: `/projects/${PROJECT_ID}`,
    url: `/api/v1/admin/projects/${PROJECT_ID}`,
    record: project(),
    label: project().title,
  },
];

let first: PageCrumbTrail | null | undefined;
let current: PageCrumbTrail | null = null;
const setTrail = (update: (now: PageCrumbTrail | null) => PageCrumbTrail | null): void => {
  current = update(current);
  if (first === undefined) first = current;
};

beforeEach(() => {
  first = undefined;
  current = null;
  getSpy.mockReset();
});

describe('record screens — the breadcrumb names the record', () => {
  it.each(SCREENS)('$name', async ({ ui, pattern, path, url, record, label }) => {
    getSpy.mockImplementation(async (asked: string) => {
      if (asked === url) return { data: record };
      if (asked.includes('/workflow')) return { data: WORKFLOW };
      if (asked.includes('order-status')) return ORDER_STATUS_GRAPH;
      return { data: [], items: [] };
    });
    renderWithI18n(
      withSession(
        <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
          <MemoryRouter initialEntries={[path]}>
            <BreadcrumbTrailContext.Provider value={setTrail}>
              <Routes>
                <Route path={pattern} element={ui} />
              </Routes>
            </BreadcrumbTrailContext.Provider>
          </MemoryRouter>
        </AppLanguageContext.Provider>,
        {
          session: adminSession({ permissions: ['*'] }),
          presence: modulePresence({ present: ['quote_requests', 'crm', 'projects', 'organizations'] }),
          contributions: [],
        },
      ),
      bundle,
    );
    expect(first?.crumbs).toEqual([{ label: '', href: null }]);
    await waitFor(() => expect(current?.crumbs).toEqual([{ label, href: null }]));
    expect(current?.pathname).toBe(path);
  });
});
