import { StrictMode, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { AdminModulePresenceResponse } from '@endora-commerce/contracts';
import { setMobileViewport } from '../../setup';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { ME_ID, TASK_ID, en, historyPage, taskDetail, workflow } from './tasks-fixtures';

/**
 * `task.detail.tabs` — the tabs other modules add to the Task detail's strip
 * (`specs/197-universal-record-tabs/`, WP-9: RT10 – RT14, FR-010 – FR-014, FR-020; User Story 5).
 *
 * `tasks` enumerates the zone with `useRecordTabZone`, splices the contributed run between
 * *Attachments* and *History*, which stays last, and selects a tab from `?tab=<id>`, which it
 * already owned: the default tab, *Comments*, stays the bare address. The screen names no
 * contributor: the contributor here is a test-only module, `test_probe`, present only in this file.
 *
 * The screen has no page Save — every edit on it is written where it is made — so WP-5's FR-012
 * case (a contributed write leaving the page Save count at 0) has nothing to count here.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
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

const { TaskDetail } = await import('../../../../packages/modules/tasks/src/admin/pages/TaskDetail');

function shippedBundle(relativePath: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf8')) as Record<string, string>;
}

const PROBE = 'test_probe';
const TASKS_PRESENT = ['tasks', 'admin_users'];
const TASKS_PERMISSIONS = ['tasks:read', 'tasks:write'];

const COMMENTS = en('detail.comments');
const ATTACHMENTS = en('attachments.title');
const HISTORY = en('detail.history');
/** The screen's own tabs before the contributed run, in order. */
const OWN = [COMMENTS, ATTACHMENTS];

interface ProbeProps {
  readonly taskId: string;
}

function ProbePanel({ taskId }: ProbeProps): ReactNode {
  return <p>{`probe panel for ${taskId}`}</p>;
}

const counter = vi.fn((_props: ProbeProps, _signal: AbortSignal) => Promise.resolve(3));
const countModule = vi.fn(() => Promise.resolve({ default: counter }));
const panelModule = vi.fn(() => Promise.resolve({ default: ProbePanel }));

/** The test-only contributor's tabs, each behind a permission of its own. */
const PROBE_CONTRIBUTIONS: AdminContributions = {
  zones: [
    // Registered first but heavier: Files (100) is drawn before Hours (200).
    recordTabComponent('task.detail.tabs', panelModule, {
      tab: { id: 'test_probe.hours', labelKey: 'recordTab.hours', countLabelKey: 'recordTab.countLabel' },
      count: countModule,
      weight: 200,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('task.detail.tabs', panelModule, {
      tab: { id: 'test_probe.files', labelKey: 'recordTab.files' },
      weight: 100,
      requiredPermission: 'test_probe:read',
    }),
    // One of the screen's own ids: never drawn.
    recordTabComponent('task.detail.tabs', panelModule, {
      tab: { id: 'attachments', labelKey: 'recordTab.reserved' },
      weight: 300,
      requiredPermission: 'test_probe:read',
    }),
    // A second contribution with Hours' id: the earlier (lighter) one wins.
    recordTabComponent('task.detail.tabs', panelModule, {
      tab: { id: 'test_probe.hours', labelKey: 'recordTab.duplicate' },
      weight: 400,
      requiredPermission: 'test_probe:read',
    }),
  ],
};

const REGISTRY = [{ moduleId: PROBE, contributions: PROBE_CONTRIBUTIONS }];

const PROBE_BUNDLE = {
  'recordTab.hours': 'Hours',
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
      <output data-testid="state">{JSON.stringify(location.state ?? null)}</output>
    </>
  );
}

type Axis = 'platform' | 'operator';

/** The presence projection, with `test_probe` present, or off on one axis. */
function presence(off?: Axis): AdminModulePresenceResponse {
  const base = modulePresence({ present: [...TASKS_PRESENT, PROBE] });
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

function renderDetail(
  options: {
    query?: string;
    state?: unknown;
    permissions?: readonly string[];
    off?: Axis;
    registry?: typeof REGISTRY | [];
  } = {},
): void {
  const search = options.query === undefined ? '' : `?${options.query}`;
  render(
    <StrictMode>
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        <TranslationProvider
          language="en"
          initialBundle={{
            core: shippedBundle('../packages/modules/_i18n/i18n/en.json'),
            tasks: shippedBundle('../packages/modules/tasks/i18n/en.json'),
            [PROBE]: PROBE_BUNDLE,
          }}
        >
          {withSession(
            <MemoryRouter initialEntries={[{ pathname: `/tasks/${TASK_ID}`, search, state: options.state ?? null }]}>
              <Routes>
                <Route
                  path="/tasks/:id"
                  element={
                    <>
                      <TaskDetail />
                      <LocationProbe />
                    </>
                  }
                />
              </Routes>
            </MemoryRouter>,
            {
              session: adminSession({
                permissions: options.permissions ?? [...TASKS_PERMISSIONS, 'test_probe:read'],
                id: ME_ID,
              }),
              presence: presence(options.off),
              registry: [],
              contributions: options.registry ?? REGISTRY,
            },
          )}
        </TranslationProvider>
      </AppLanguageContext.Provider>
    </StrictMode>,
  );
}

/** Waits for the Task read: its tab strip is drawn once it is. */
async function loaded(): Promise<void> {
  await screen.findByRole('heading', { level: 1, name: /Order the racking/ });
  await screen.findByRole('tablist', { name: en('detail.tabs') });
}

const tabs = (): HTMLElement[] => within(screen.getByRole('tablist', { name: en('detail.tabs') })).getAllByRole('tab');
const tabNames = (): string[] => tabs().map((tab) => tab.textContent ?? '');
const selected = (): HTMLElement => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!;
const address = (): string => screen.getByTestId('location').textContent ?? '';
const search = (): URLSearchParams => new URLSearchParams(address().split('?')[1] ?? '');
const hoursDrawn = async (): Promise<void> => {
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Hours, entries: 3' })).toBeInTheDocument());
};

beforeEach(() => {
  setMobileViewport(false);
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/tasks/${TASK_ID}`) return Promise.resolve({ data: taskDetail() });
    if (path === '/api/v1/admin/tasks/workflow') return Promise.resolve({ data: workflow() });
    if (path.includes('/history')) return Promise.resolve(historyPage([]));
    return Promise.resolve({ data: [] });
  });
  counter.mockClear();
  countModule.mockClear();
  panelModule.mockClear();
});
afterEach(() => cleanup());

describe('TaskDetail — the task.detail.tabs zone (spec 197 WP-9)', () => {
  it('splices the contributed run between Attachments and History, ordered by weight, with its count and accessible name', async () => {
    renderDetail();
    await loaded();
    await hoursDrawn();
    expect(tabNames()).toEqual([...OWN, 'Files', 'Hours 3', HISTORY]);
    expect(counter).toHaveBeenCalledWith({ taskId: TASK_ID }, expect.any(AbortSignal));
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws neither a reserved id nor a duplicate id', async () => {
    renderDetail();
    await loaded();
    await hoursDrawn();
    const names = tabNames();
    expect(names).not.toContain('Reserved probe');
    expect(names).not.toContain('Duplicate probe');
    expect(names.filter((name) => name === ATTACHMENTS)).toHaveLength(1);
  });

  it('marks the contributed button and its panel with data-module', async () => {
    renderDetail({ query: 'tab=test_probe.files' });
    await loaded();
    const button = await screen.findByRole('tab', { name: 'Files' });
    expect(button).toHaveAttribute('data-module', PROBE);
    const panel = screen.getByRole('tabpanel');
    const body = await within(panel).findByText(`probe panel for ${TASK_ID}`);
    expect(body.closest('[data-module]')).toHaveAttribute('data-module', PROBE);
    // The screen's own tabs carry none.
    expect(screen.getByRole('tab', { name: COMMENTS })).not.toHaveAttribute('data-module');
  });

  it('selects a contributed tab from ?tab=<id> on first paint', async () => {
    renderDetail({ query: 'tab=test_probe.hours' });
    await loaded();
    await waitFor(() => expect(selected()).toHaveAccessibleName('Hours, entries: 3'));
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${TASK_ID}`)).toBeInTheDocument();
    expect(search().get('tab')).toBe('test_probe.hours');
  });

  it('opens a contributed tab on select, replacing the entry and keeping the other parameters and the navigation state', async () => {
    renderDetail({ query: 'returnTo=%2Forders%2F1%3Ftab%3Dtasks', state: { from: 'list' } });
    await loaded();
    await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.files'));
    expect(search().get('returnTo')).toBe('/orders/1?tab=tasks');
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify({ from: 'list' }));
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${TASK_ID}`)).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-labelledby', selected().id);
  });

  it('keeps the default tab the bare address, and the navigation state, when going back to it', async () => {
    renderDetail({ query: 'tab=test_probe.files', state: { from: 'list' } });
    await loaded();
    await screen.findByRole('tab', { name: 'Files' });
    await userEvent.click(screen.getByRole('tab', { name: COMMENTS }));
    await waitFor(() => expect(search().has('tab')).toBe(false));
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify({ from: 'list' }));
    expect(selected().textContent).toBe(COMMENTS);
  });

  it('keeps the navigation state when switching between the screen’s own tabs', async () => {
    renderDetail({ state: { from: 'list' } });
    await loaded();
    await userEvent.click(screen.getByRole('tab', { name: ATTACHMENTS }));
    await waitFor(() => expect(search().get('tab')).toBe('attachments'));
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify({ from: 'list' }));
  });

  it.each([
    ['switched off on the platform axis', { off: 'platform' as const }],
    ['switched off by the operator', { off: 'operator' as const }],
    ['not readable', { permissions: TASKS_PERMISSIONS }],
  ])('is absent, costs no chunk and no count, and ?tab= opens Comments, when its module is %s', async (_case, hidden) => {
    renderDetail({ query: 'tab=test_probe.files', ...hidden });
    await loaded();
    expect(selected().textContent).toBe(COMMENTS);
    expect(tabNames()).toEqual([...OWN, HISTORY]);
    expect(search().get('tab')).toBe('test_probe.files');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('opens the screen’s own History from ?tab=history, still last', async () => {
    renderDetail({ query: 'tab=history' });
    await loaded();
    await hoursDrawn();
    expect(selected().textContent).toBe(HISTORY);
    expect(tabs().at(-1)).toBe(selected());
  });

  it('draws the screen’s own strip unchanged when nobody contributes', async () => {
    renderDetail({ registry: [] });
    await loaded();
    expect(tabNames()).toEqual([...OWN, HISTORY]);
  });

  it('calls the hook once and names no contributor (FR-016)', () => {
    const source = readFileSync(resolve(process.cwd(), '../packages/modules/tasks/src/admin/pages/TaskDetail.tsx'), 'utf8');
    expect(source.match(/useRecordTabZone\(/g)).toHaveLength(1);
    expect(source).toContain("useRecordTabZone('task.detail.tabs'");
    expect(source).not.toMatch(/test_probe/);
  });
});
