import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import type { RenderResult } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type {
  MyStaffAnnouncementItem,
  MyStaffAnnouncementOpenResponse,
  StaffAnnouncementAudienceOptions,
  StaffAnnouncementDetail,
  StaffAnnouncementListItem,
  StaffAnnouncementReportResponse,
  StaffAnnouncementReportRow,
} from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Shared fixtures of the staff-announcement screen tests
 * (`specs/212-staff-announcements/`, tasks T059–T072).
 *
 * **The screens are rendered over the shipped English bundles**, the module's
 * own `i18n/en.json` and `_i18n`'s, so a test names a control by the sentence an
 * operator reads, through {@link en} — which throws for a key the bundle does
 * not carry, so a screen asking for a key nobody wrote fails here rather than
 * rendering `staff_announcements.some.key` in production.
 */

function shippedBundle(relativePath: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf8')) as Record<string, string>;
}

export const MODULE_BUNDLE = shippedBundle('../packages/modules/staff_announcements/i18n/en.json');
const CORE_BUNDLE = shippedBundle('../packages/modules/_i18n/i18n/en.json');

function sentence(bundle: Record<string, string>, scope: string, key: string, params: Record<string, string | number>): string {
  const template = bundle[key];
  if (template === undefined) {
    throw new Error(`[staff_announcements fixtures] the shipped English ${scope} bundle has no key "${key}".`);
  }
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** The English sentence of one of the module's own keys. */
export function en(key: string, params: Record<string, string | number> = {}): string {
  return sentence(MODULE_BUNDLE, 'staff_announcements', key, params);
}

/** The English sentence of a key the host's shared bundle owns. */
export function core(key: string, params: Record<string, string | number> = {}): string {
  return sentence(CORE_BUNDLE, 'core', key, params);
}

export const MANAGE = 'staff_announcements:manage';

const LIST_PATH = '/staff-announcements';

/** Where the router is — rendered so a test can see a navigation land. */
function Location(): ReactElement {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>;
}

/** Mount a screen at `path` (matched against `pattern`) under the real session and presence providers. */
export function renderScreen(
  ui: ReactElement,
  options: { readonly permissions?: readonly string[]; readonly path?: string; readonly pattern?: string } = {},
): RenderResult {
  return renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        <MemoryRouter initialEntries={[options.path ?? '/']}>
          <Routes>
            <Route path={options.pattern ?? '*'} element={ui} />
            {options.pattern === LIST_PATH ? null : <Route path={LIST_PATH} element={<p>announcements list screen</p>} />}
          </Routes>
          <Location />
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      {
        session: adminSession({ permissions: options.permissions ?? [MANAGE], id: ME_ID }),
        presence: modulePresence({ present: ['staff_announcements', 'admin_notifications'] }),
        registry: [],
      },
    ),
    { core: CORE_BUNDLE, staff_announcements: MODULE_BUNDLE },
  );
}

/** A refused request, as the kit's client throws it. */
export function apiError(status: number, code: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(status, {
    error: { code, message: `raw server message for ${code}`, ...(details ? { details } : {}) },
  } as never);
}

export const ME_ID = '00000000-0000-4000-8000-00000000ad01';
export const ANNOUNCEMENT_ID = '00000000-0000-4000-8000-000000021201';
export const OTHER_ID = '00000000-0000-4000-8000-000000021202';
export const SALES_ROLE_ID = '00000000-0000-4000-8000-0000000021a1';
export const SUPPORT_ROLE_ID = '00000000-0000-4000-8000-0000000021a2';
export const EMPTY_ROLE_ID = '00000000-0000-4000-8000-0000000021a3';

export function audienceOptions(): StaffAnnouncementAudienceOptions {
  return {
    everyone: { activeMemberCount: 15 },
    roles: [
      { id: SALES_ROLE_ID, name: 'Sales representative', activeMemberCount: 4 },
      { id: SUPPORT_ROLE_ID, name: 'Support', activeMemberCount: 3 },
      { id: EMPTY_ROLE_ID, name: 'Auditor', activeMemberCount: 0 },
    ],
  };
}

export function detail(overrides: Partial<StaffAnnouncementDetail> = {}): StaffAnnouncementDetail {
  return {
    id: ANNOUNCEMENT_ID,
    title: 'New price policy',
    body: 'From Monday the price lists change.',
    status: 'draft',
    requiresAcknowledgement: false,
    version: 3,
    author: { id: ME_ID, name: 'Ada Min' },
    audience: [{ kind: 'role', refId: SALES_ROLE_ID }],
    recipientCount: null,
    publishedAt: null,
    publishedBy: null,
    withdrawnAt: null,
    withdrawnBy: null,
    createdAt: '2026-12-10T09:00:00.000Z',
    updatedAt: '2026-12-10T09:00:00.000Z',
    ...overrides,
  };
}

export function listItem(overrides: Partial<StaffAnnouncementListItem> = {}): StaffAnnouncementListItem {
  return {
    id: ANNOUNCEMENT_ID,
    title: 'New price policy',
    status: 'published',
    author: { id: ME_ID, name: 'Ada Min' },
    requiresAcknowledgement: false,
    audience: [{ kind: 'role', refId: SALES_ROLE_ID, labelSnapshot: 'Sales representative' }],
    publishedAt: '2026-12-11T10:00:00.000Z',
    withdrawnAt: null,
    createdAt: '2026-12-10T09:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    progress: { recipients: 15, read: 12, acknowledged: null },
    ...overrides,
  };
}

export function mine(overrides: Partial<MyStaffAnnouncementItem> = {}): MyStaffAnnouncementItem {
  return {
    id: ANNOUNCEMENT_ID,
    title: 'New price policy',
    publishedAt: '2026-12-11T10:00:00.000Z',
    requiresAcknowledgement: false,
    firstReadAt: null,
    acknowledgedAt: null,
    ...overrides,
  };
}

export function opened(overrides: Partial<MyStaffAnnouncementOpenResponse> = {}): MyStaffAnnouncementOpenResponse {
  return {
    id: ANNOUNCEMENT_ID,
    title: 'New price policy',
    body: 'From Monday the price lists change.',
    publishedAt: '2026-12-11T10:00:00.000Z',
    requiresAcknowledgement: true,
    author: { id: '00000000-0000-4000-8000-0000000021b1', name: 'Olga Boss' },
    firstReadAt: '2026-12-12T08:00:00.000Z',
    acknowledgedAt: null,
    ...overrides,
  };
}

export function reportRow(overrides: Partial<StaffAnnouncementReportRow> = {}): StaffAnnouncementReportRow {
  return {
    recipientId: '00000000-0000-4000-8000-0000000021c1',
    person: { id: '00000000-0000-4000-8000-0000000021d1', name: 'Jan Nowak' },
    roleAtPublication: { id: SALES_ROLE_ID, name: 'Sales representative' },
    state: 'not_read',
    noLongerActive: false,
    firstReadAt: null,
    acknowledgedAt: null,
    ...overrides,
  };
}

export function report(overrides: Partial<StaffAnnouncementReportResponse> = {}): StaffAnnouncementReportResponse {
  return {
    announcement: {
      id: ANNOUNCEMENT_ID,
      title: 'New price policy',
      status: 'published',
      requiresAcknowledgement: true,
      publishedAt: '2026-12-11T10:00:00.000Z',
      withdrawnAt: null,
    },
    totals: { recipients: 4, read: 2, acknowledged: 1, outstanding: 1, noLongerActive: 2 },
    rows: [
      reportRow(),
      reportRow({
        recipientId: '00000000-0000-4000-8000-0000000021c2',
        person: { id: '00000000-0000-4000-8000-0000000021d2', name: 'Ewa Kowal' },
        state: 'acknowledged',
        firstReadAt: '2026-12-11T11:00:00.000Z',
        acknowledgedAt: '2026-12-11T11:05:00.000Z',
      }),
      reportRow({
        recipientId: '00000000-0000-4000-8000-0000000021c3',
        person: { id: '00000000-0000-4000-8000-0000000021d3', name: 'Piotr Gone' },
        state: 'read_not_acknowledged',
        noLongerActive: true,
        firstReadAt: '2026-12-11T12:00:00.000Z',
      }),
      reportRow({
        recipientId: '00000000-0000-4000-8000-0000000021c4',
        person: null,
        roleAtPublication: null,
        state: 'former',
        noLongerActive: true,
      }),
    ],
    ...overrides,
  };
}
