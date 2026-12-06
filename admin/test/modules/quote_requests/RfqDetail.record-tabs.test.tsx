import { StrictMode, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { AdminModulePresenceResponse } from '@endora-commerce/contracts';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { RFQ_ID, installGet, rfqPayload } from './rfq-reference-fixtures';

/**
 * `quote_request.detail.tabs` — the tabs other modules add to the quote request detail's strip
 * (`specs/197-universal-record-tabs/`, WP-7: RT10 – RT14, FR-010 – FR-014, FR-020, FR-027; User
 * Story 5).
 *
 * `quote_requests` enumerates the zone with `useRecordTabZone`, splices the contributed run between
 * `modify` and `history`, and selects a tab from `?tab=<id>`, which it gains here: the screen kept
 * its tab in local state before. The Modify draft stays mounted (hidden) across a switch to a
 * contributed tab, as it does across a switch to History. The screen names no contributor: the
 * contributor here is a test-only module, `test_probe`, present only in this file.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return { ...actual, CustomFieldValuesPanel: () => null, ProductPicker: () => null };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

const PROBE = 'test_probe';
const CORE_EN = shippedCoreBundle('en').core!;
const OVERVIEW = CORE_EN['rfq.detail.tabs.overview']!;
const MODIFY = CORE_EN['rfq.detail.tabs.modify']!;
const HISTORY = CORE_EN['rfq.detail.tabs.history']!;
const AGREED_PRICE = CORE_EN['rfq.detail.modify.agreedUnitPrice']!;

interface ProbeProps {
  readonly quoteRequestId: string;
}

function ProbePanel({ quoteRequestId }: ProbeProps): ReactNode {
  return <p>{`probe panel for ${quoteRequestId}`}</p>;
}

const counter = vi.fn((_props: ProbeProps, _signal: AbortSignal) => Promise.resolve(3));
const countModule = vi.fn(() => Promise.resolve({ default: counter }));
const panelModule = vi.fn(() => Promise.resolve({ default: ProbePanel }));

/** The test-only contributor's tabs, each behind a permission of its own. */
const PROBE_CONTRIBUTIONS: AdminContributions = {
  zones: [
    // Registered first but heavier: Files (100) is drawn before Notes (200).
    recordTabComponent('quote_request.detail.tabs', panelModule, {
      tab: { id: 'test_probe.notes', labelKey: 'recordTab.notes', countLabelKey: 'recordTab.countLabel' },
      count: countModule,
      weight: 200,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('quote_request.detail.tabs', panelModule, {
      tab: { id: 'test_probe.files', labelKey: 'recordTab.files' },
      weight: 100,
      requiredPermission: 'test_probe:read',
    }),
    // One of the screen's own ids: never drawn.
    recordTabComponent('quote_request.detail.tabs', panelModule, {
      tab: { id: 'modify', labelKey: 'recordTab.reserved' },
      weight: 300,
      requiredPermission: 'test_probe:read',
    }),
    // A second contribution with Notes' id: the earlier (lighter) one wins.
    recordTabComponent('quote_request.detail.tabs', panelModule, {
      tab: { id: 'test_probe.notes', labelKey: 'recordTab.duplicate' },
      weight: 400,
      requiredPermission: 'test_probe:read',
    }),
  ],
};

const REGISTRY = [{ moduleId: PROBE, contributions: PROBE_CONTRIBUTIONS }];

const PROBE_BUNDLE = {
  'recordTab.notes': 'Notes',
  'recordTab.files': 'Files',
  'recordTab.reserved': 'Reserved probe',
  'recordTab.duplicate': 'Duplicate probe',
  'recordTab.countLabel': '{label}, entries: {count}',
};

function LocationProbe(): ReactElement {
  const location = useLocation();
  const type = useNavigationType();
  return (
    <>
      <output data-testid="location">{location.pathname + location.search}</output>
      <output data-testid="navigation">{type}</output>
    </>
  );
}

type Axis = 'platform' | 'operator';

/** The presence projection, with `test_probe` present, or off on one axis. */
function presence(off?: Axis): AdminModulePresenceResponse {
  const base = modulePresence({ present: [...everyDeclaredModule(), PROBE] });
  if (off === undefined) return base;
  return {
    ...base,
    modules: base.modules.map((row) =>
      row.id !== PROBE
        ? row
        : off === 'platform'
          ? { ...row, present: false, platformState: 'disabled', activated: true }
          : { ...row, present: false, platformState: 'installed', activated: false },
    ),
  };
}

/** The request (Pending, or closed), an empty history, and a refused price probe. */
function installRequest(status = 'Pending'): void {
  installGet(getSpy, {}, 'reject', postSpy);
  getSpy.mockImplementation((url: string) => {
    if (url === `/api/v1/admin/quote-requests/${RFQ_ID}/history`) return Promise.resolve({ data: { entries: [] } });
    if (url.startsWith('/api/v1/admin/quote-requests/')) return Promise.resolve({ data: { ...rfqPayload(), status } });
    return Promise.resolve({ data: {} });
  });
}

function renderDetail(
  options: { query?: string; permissions?: readonly string[]; off?: Axis; registry?: typeof REGISTRY | []; status?: string } = {},
): void {
  installRequest(options.status);
  const query = options.query === undefined ? '' : `?${options.query}`;
  render(
    <StrictMode>
      <TranslationProvider
        language="en"
        initialBundle={{ ...shippedCoreBundle('en'), ...shippedModuleBundle('quote_requests', 'en'), [PROBE]: PROBE_BUNDLE }}
      >
        {withSession(
          <MemoryRouter initialEntries={[`/quote-requests/${RFQ_ID}${query}`]}>
            <Routes>
              <Route
                path="/quote-requests/:id"
                element={
                  <>
                    <RfqDetail />
                    <LocationProbe />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>,
          {
            session: adminSession({ permissions: options.permissions ?? ['rfqs:handle', 'test_probe:read'] }),
            presence: presence(options.off),
            contributions: options.registry ?? REGISTRY,
          },
        )}
      </TranslationProvider>
    </StrictMode>,
  );
}

/** Waits for the request read: its tab strip is drawn once it is. */
async function loaded(): Promise<void> {
  await screen.findByRole('tablist');
}

const tabs = (): HTMLElement[] => within(screen.getByRole('tablist')).getAllByRole('tab');
const tabNames = (): string[] => tabs().map((tab) => tab.textContent ?? '');
const selected = (): HTMLElement => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!;
const address = (): string => screen.getByTestId('location').textContent ?? '';
const search = (): URLSearchParams => new URLSearchParams(address().split('?')[1] ?? '');
const notesDrawn = async (): Promise<void> => {
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Notes, entries: 3' })).toBeInTheDocument());
};

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  counter.mockClear();
  countModule.mockClear();
  panelModule.mockClear();
});
afterEach(() => cleanup());

describe('RfqDetail — the quote_request.detail.tabs zone (spec 197 WP-7)', () => {
  it('splices the contributed run between Modify and History, ordered by weight, with its count and accessible name', async () => {
    renderDetail();
    await loaded();
    await notesDrawn();
    expect(tabNames()).toEqual([OVERVIEW, MODIFY, 'Files', 'Notes 3', HISTORY]);
    expect(counter).toHaveBeenCalledWith({ quoteRequestId: RFQ_ID }, expect.any(AbortSignal));
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('keeps History last on a closed request, which has no Modify tab', async () => {
    renderDetail({ status: 'Approved' });
    await loaded();
    await notesDrawn();
    expect(tabNames()).toEqual([OVERVIEW, 'Files', 'Notes 3', HISTORY]);
  });

  it('draws neither a reserved id nor a duplicate id', async () => {
    renderDetail();
    await loaded();
    await notesDrawn();
    const names = tabNames();
    expect(names).not.toContain('Reserved probe');
    expect(names).not.toContain('Duplicate probe');
    expect(names.filter((name) => name.startsWith(MODIFY))).toHaveLength(1);
  });

  it('marks the contributed button and its panel with data-module', async () => {
    renderDetail({ query: 'tab=test_probe.files' });
    await loaded();
    const button = await screen.findByRole('tab', { name: 'Files' });
    expect(button).toHaveAttribute('data-module', PROBE);
    const panel = screen.getByRole('tabpanel');
    const body = await within(panel).findByText(`probe panel for ${RFQ_ID}`);
    expect(body.closest('[data-module]')).toHaveAttribute('data-module', PROBE);
    // The screen's own tabs carry none.
    expect(screen.getByRole('tab', { name: OVERVIEW })).not.toHaveAttribute('data-module');
  });

  it('opens Overview for an address without ?tab=, and leaves the address bare', async () => {
    renderDetail();
    await loaded();
    expect(selected().textContent).toBe(OVERVIEW);
    expect(search().has('tab')).toBe(false);
  });

  it('opens a contributed tab on select, replacing the address and keeping the other parameters', async () => {
    renderDetail({ query: 'returnTo=%2Fquote-requests%3Fstatus%3DPending' });
    await loaded();
    await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.files'));
    expect(search().get('returnTo')).toBe('/quote-requests?status=Pending');
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${RFQ_ID}`)).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-labelledby', selected().id);
  });

  it('selects the screen’s own tabs through ?tab= too, replacing the address', async () => {
    renderDetail();
    await loaded();
    await userEvent.click(screen.getByRole('tab', { name: HISTORY }));
    await waitFor(() => expect(search().get('tab')).toBe('history'));
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    expect(selected().textContent).toBe(HISTORY);
  });

  it('selects a contributed tab from ?tab=<id> on first paint', async () => {
    renderDetail({ query: 'tab=test_probe.notes' });
    await loaded();
    await waitFor(() => expect(selected()).toHaveAccessibleName('Notes, entries: 3'));
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${RFQ_ID}`)).toBeInTheDocument();
    expect(search().get('tab')).toBe('test_probe.notes');
  });

  it('opens Modify from ?tab=modify on first paint', async () => {
    renderDetail({ query: 'tab=modify' });
    await loaded();
    expect(selected().textContent).toBe(MODIFY);
    expect(await screen.findByRole('spinbutton', { name: AGREED_PRICE })).toBeInTheDocument();
  });

  it('opens Overview for ?tab=modify on a closed request, and leaves the address alone', async () => {
    renderDetail({ query: 'tab=modify', status: 'Approved' });
    await loaded();
    expect(selected().textContent).toBe(OVERVIEW);
    expect(search().get('tab')).toBe('modify');
  });

  it.each([
    ['switched off on the platform axis', { off: 'platform' as const }],
    ['switched off by the operator', { off: 'operator' as const }],
    ['not readable', { permissions: ['rfqs:handle'] }],
  ])('is absent, costs no chunk and no count, and ?tab= opens Overview, when its module is %s', async (_case, hidden) => {
    renderDetail({ query: 'tab=test_probe.files', ...hidden });
    await loaded();
    expect(selected().textContent).toBe(OVERVIEW);
    expect(tabNames()).toEqual([OVERVIEW, MODIFY, HISTORY]);
    expect(search().get('tab')).toBe('test_probe.files');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('keeps the Modify draft across a switch to a contributed tab and back (US5 scenario 2)', async () => {
    renderDetail();
    await loaded();
    await userEvent.click(screen.getByRole('tab', { name: MODIFY }));
    const input = (await screen.findByRole('spinbutton', { name: AGREED_PRICE })) as HTMLInputElement;
    expect(input.value).toBe('100.00');
    await userEvent.clear(input);
    await userEvent.type(input, '95');

    await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${RFQ_ID}`)).toBeInTheDocument();
    // Hidden, the draft is not exposed on the contributed tab.
    expect(screen.queryByRole('spinbutton', { name: AGREED_PRICE })).toBeNull();
    // Selecting the contributed tab asked nothing: no unsaved-changes dialog.
    expect(screen.queryByRole('dialog')).toBeNull();

    await userEvent.click(screen.getByRole('tab', { name: new RegExp(`^${MODIFY}`) }));
    expect((screen.getByRole('spinbutton', { name: AGREED_PRICE }) as HTMLInputElement).value).toBe('95');
  });

  it('draws the screen’s own strip unchanged when nobody contributes', async () => {
    renderDetail({ registry: [] });
    await loaded();
    expect(tabNames()).toEqual([OVERVIEW, MODIFY, HISTORY]);
  });

  it('calls the hook once and names no contributor (FR-016)', () => {
    const source = readFileSync(
      resolve(process.cwd(), '../packages/modules/quote_requests/src/admin/pages/RfqDetail.tsx'),
      'utf8',
    );
    expect(source.match(/useRecordTabZone\(/g)).toHaveLength(1);
    expect(source).toContain("useRecordTabZone('quote_request.detail.tabs'");
    expect(source).not.toMatch(/test_probe/);
  });
});
