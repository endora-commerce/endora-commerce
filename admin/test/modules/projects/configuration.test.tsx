import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { en, renderProjects } from './projects-fixtures';

/**
 * Project configuration is one place with three views (issue #1557, UX audit
 * WORK-06): one sidebar row, *Project configuration*, opening a route-tab
 * strip Templates | Roles | Loss reasons. They used to be three rows of the
 * "Projects & tasks" section, two of them for two-column dictionaries.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { contributions } = await import('../../../../packages/modules/projects/src/admin/index');
const { manifest } = await import('../../../../packages/modules/projects/src/manifest');
const { TemplatesList } = await import('../../../../packages/modules/projects/src/admin/pages/TemplatesList');
const { RolesPage } = await import('../../../../packages/modules/projects/src/admin/pages/RolesPage');
const { LossReasonsPage } = await import('../../../../packages/modules/projects/src/admin/pages/LossReasonsPage');
const { OrganizationRolesPage } = await import('../../../../packages/modules/projects/src/admin/pages/OrganizationRolesPage');
const { ProjectConfigurationRedirect } = await import(
  '../../../../packages/modules/projects/src/admin/pages/ProjectConfigurationRedirect'
);

const CONFIGURER = ['projects:read', 'projects:configure'];
const CONFIGURATION = '/projects/settings';

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  patchSpy.mockReset();
  getSpy.mockImplementation(() => new Promise(() => {}));
});

function Address(): ReactElement {
  const { pathname, search, hash } = useLocation();
  return <p data-testid="address">{`${pathname}${search}${hash}`}</p>;
}

describe('Project configuration — one sidebar row', () => {
  it('is one row on projects:configure, at the prefix of every configuration screen', () => {
    const configureRows = (contributions.nav ?? []).filter((row) => row.requiredPermission === 'projects:configure');
    expect(configureRows).toHaveLength(1);
    expect(configureRows[0]).toMatchObject({ to: CONFIGURATION, labelKey: 'nav.configuration.label' });
    expect(en('nav.configuration.label')).toBe('Project configuration');

    const screens = (contributions.routes ?? [])
      .filter((route) => route.requiredPermission === 'projects:configure')
      .map((route) => route.path)
      .filter((path) => path === CONFIGURATION || path.startsWith(`${CONFIGURATION}/`));
    expect(screens).toEqual([
      CONFIGURATION,
      `${CONFIGURATION}/templates/new`,
      `${CONFIGURATION}/templates/:id`,
      `${CONFIGURATION}/roles`,
      `${CONFIGURATION}/loss-reasons`,
      `${CONFIGURATION}/organization-roles`,
    ]);
  });

  it('keeps a palette action on every tab (Principle XVI), each on a route that exists', () => {
    const paths = new Set((contributions.routes ?? []).map((route) => route.path));
    const targets = Object.fromEntries((manifest.actions ?? []).map((action) => [action.id, action.targetRoute]));
    expect(targets).toMatchObject({
      'open-project-templates': CONFIGURATION,
      'open-project-roles': `${CONFIGURATION}/roles`,
      'open-project-loss-reasons': `${CONFIGURATION}/loss-reasons`,
      'open-project-organization-roles': `${CONFIGURATION}/organization-roles`,
    });
    for (const target of Object.values(targets)) expect(paths.has(target)).toBe(true);
  });

  // The addresses before issue #1557, for bookmarks and links already sent.
  it.each([
    ['/projects/templates', CONFIGURATION],
    ['/projects/templates/new', `${CONFIGURATION}/templates/new`],
    ['/projects/templates/00000000-0000-4000-8000-0000000007a1?x=1', `${CONFIGURATION}/templates/00000000-0000-4000-8000-0000000007a1?x=1`],
    ['/projects/roles', `${CONFIGURATION}/roles`],
    ['/projects/loss-reasons', `${CONFIGURATION}/loss-reasons`],
  ])('%s lands on %s', async (from, to) => {
    renderProjects(
      <Routes>
        <Route path={CONFIGURATION} element={<Address />} />
        <Route path="/projects/templates/*" element={<ProjectConfigurationRedirect />} />
        <Route path="/projects/roles" element={<ProjectConfigurationRedirect />} />
        <Route path="/projects/loss-reasons" element={<ProjectConfigurationRedirect />} />
        <Route path={`${CONFIGURATION}/*`} element={<Address />} />
      </Routes>,
      { permissions: CONFIGURER, path: from },
    );
    expect((await screen.findByTestId('address')).textContent).toBe(to);
  });

  it('redirects every old address it declares', () => {
    const paths = (contributions.routes ?? []).map((route) => route.path);
    for (const old of ['/projects/templates', '/projects/templates/new', '/projects/templates/:id', '/projects/roles', '/projects/loss-reasons']) {
      expect(paths, old).toContain(old);
    }
  });
});

describe('Project configuration — the tab strip', () => {
  const screens: ReadonlyArray<readonly [string, () => ReactElement, string]> = [
    [CONFIGURATION, () => <TemplatesList />, 'configuration.tab.templates'],
    [`${CONFIGURATION}/roles`, () => <RolesPage />, 'configuration.tab.roles'],
    [`${CONFIGURATION}/loss-reasons`, () => <LossReasonsPage />, 'configuration.tab.lossReasons'],
    [`${CONFIGURATION}/organization-roles`, () => <OrganizationRolesPage />, 'configuration.tab.organizationRoles'],
  ];

  it.each(screens)('%s shows every tab with its own selected', (path, ui, labelKey) => {
    renderProjects(ui(), { permissions: CONFIGURER, path });
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute('href')])).toEqual([
      [en('configuration.tab.templates'), CONFIGURATION],
      [en('configuration.tab.roles'), `${CONFIGURATION}/roles`],
      [en('configuration.tab.lossReasons'), `${CONFIGURATION}/loss-reasons`],
      [en('configuration.tab.organizationRoles'), `${CONFIGURATION}/organization-roles`],
    ]);
    const selected = tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true');
    expect(selected.map((tab) => tab.textContent)).toEqual([en(labelKey)]);
  });
});

/**
 * `specs/223-project-value-and-parties/` FR-026, FR-027 — the Organization roles
 * tab keeps its own list, which starts empty: the empty state says what a role
 * is for and adds the first one there.
 */
describe('Project configuration — the Organization roles', () => {
  const API = '/api/v1/admin/projects/organization-roles';

  const LANGUAGES_API = '/api/v1/admin/i18n/languages';
  /** The languages enabled on the Languages screen, German among them (issue #2583). */
  const ENABLED = ['en', 'pl', 'de'];

  it('reads its own list and adds the first role to it, not to another dictionary', async () => {
    getSpy.mockImplementation(async (path: string) =>
      path === LANGUAGES_API ? { data: ENABLED.map((code) => ({ code })) } : { data: [] },
    );
    postSpy.mockImplementation(async (_path: string, body: { defaultName: string; name: Record<string, string> }) => ({
      data: { id: '00000000-0000-4000-8000-0000000223a1', code: 'installer', label: body.defaultName, isSystem: false, archivedAt: null, position: 10, ...body },
    }));
    renderProjects(<OrganizationRolesPage />, { permissions: CONFIGURER, path: `${CONFIGURATION}/organization-roles` });
    expect(await screen.findByText(en('organizationRoles.empty.description'))).toBeTruthy();
    expect(getSpy).toHaveBeenCalledWith(`${API}?active=true`);

    await userEvent.click(screen.getByRole('button', { name: en('organizationRoles.add') }));
    const dialog = await screen.findByRole('dialog', { name: en('organizationRoles.addTitle') });
    await userEvent.type(await within(dialog).findByLabelText(en('dictionary.field.name', { language: 'English' })), 'Installer');
    await userEvent.type(within(dialog).getByLabelText(en('dictionary.field.name', { language: 'Polish' })), 'Wykonawca');
    await userEvent.click(within(dialog).getByRole('button', { name: en('dictionary.save') }));
    expect(postSpy).toHaveBeenCalledWith(API, { defaultName: 'Installer', name: { en: 'Installer', pl: 'Wykonawca' } });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  // Issue #2583 (owner ruling of 2026-12-15) holds for Organization roles as for Project roles:
  // a field and a column per enabled translation language, and a name stored in a language
  // switched off since kept.
  it('names a role in every enabled language, German included, and keeps one switched off since', async () => {
    const ARCHITECT = {
      id: '00000000-0000-4000-8000-0000000223a2',
      code: 'architect',
      defaultName: 'Architect',
      name: { en: 'Architect', fr: 'Architecte', de: 'Architekt' },
      label: 'Architect',
      isSystem: false,
      archivedAt: null,
      position: 10,
    };
    patchSpy.mockResolvedValue({ data: ARCHITECT });
    getSpy.mockImplementation(async (path: string) =>
      path === LANGUAGES_API ? { data: ENABLED.map((code) => ({ code })) } : { data: [ARCHITECT] },
    );
    renderProjects(<OrganizationRolesPage />, { permissions: CONFIGURER, path: `${CONFIGURATION}/organization-roles` });
    const table = await screen.findByRole('table');
    expect(
      await within(table).findByRole('columnheader', { name: en('dictionary.col.name', { language: 'German' }) }),
    ).toBeTruthy();
    expect(within(table).getByText('Architekt')).toBeTruthy();

    await userEvent.click(within(table).getByRole('button', { name: en('dictionary.actionsFor', { name: 'Architect' }) }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en('dictionary.rename') }));
    const dialog = await screen.findByRole('dialog', { name: en('dictionary.renameTitle', { name: 'Architect' }) });
    const french = await within(dialog).findByLabelText(en('dictionary.field.name', { language: 'French' }));
    expect((french as HTMLInputElement).value).toBe('Architecte');
    const german = within(dialog).getByLabelText(en('dictionary.field.name', { language: 'German' }));
    await userEvent.clear(german);
    await userEvent.type(german, 'Architektin');
    await userEvent.click(within(dialog).getByRole('button', { name: en('dictionary.save') }));
    expect(patchSpy).toHaveBeenCalledWith(`${API}/${ARCHITECT.id}`, {
      defaultName: 'Architect',
      name: { en: 'Architect', fr: 'Architecte', de: 'Architektin' },
    });
  });
});
