import { useState, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectDetail } from '@endora-commerce/contracts';
import {
  ORGANIZATION_ID,
  ORGANIZATION_ROLES,
  ORGANIZATION_ROLE_DESIGNER,
  ORGANIZATION_ROLE_INSTALLER,
  ORGANIZATION_ROLE_RETIRED,
  PROJECT_ID,
  core,
  detail,
  en,
  renderProjects,
} from './projects-fixtures';

/**
 * The *Organizations* section of a Project's *Overview*
 * (`specs/223-project-value-and-parties/` FR-028, FR-030, FR-032;
 * `contracts/admin-surfaces.md` §3): each Organization with its role, edited
 * in place by a writer and saved whole, once, against `configurationVersion`.
 */

const getSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: (...args: unknown[]) => putSpy(...args),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { ProjectOrganizations } = await import(
  '../../../../packages/modules/projects/src/admin/components/ProjectOrganizations'
);

const BETA_ID = '00000000-0000-4000-8000-0000000000a2';
const GAMMA_ID = '00000000-0000-4000-8000-0000000000a3';
const PUT = `/api/v1/admin/projects/${PROJECT_ID}/organizations`;

/** Acme holds a role archived since; Gamma holds none. */
const HELD = detail({
  configurationVersion: 4,
  organizations: [
    { id: ORGANIZATION_ID, name: 'Acme', role: { id: ORGANIZATION_ROLE_RETIRED, name: 'Surveyor', archived: true } },
    { id: GAMMA_ID, name: 'Gamma', role: null },
  ],
});

let reread: ProjectDetail;

beforeEach(() => {
  getSpy.mockReset();
  putSpy.mockReset();
  reread = detail({ ...HELD, configurationVersion: 5 });
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/projects/organization-roles') return Promise.resolve({ data: ORGANIZATION_ROLES });
    if (path.startsWith('/api/v1/admin/projects/lookups/organizations')) {
      return Promise.resolve({ data: [{ id: BETA_ID, name: 'Beta' }] });
    }
    if (path === `/api/v1/admin/projects/${PROJECT_ID}`) return Promise.resolve({ data: reread });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

/** The section over a Project the screen keeps, as the Overview does. */
function Section({ initial }: { initial: ProjectDetail }): ReactElement {
  const [project, setProject] = useState(initial);
  return <ProjectOrganizations project={project} onChange={setProject} />;
}

function section(): HTMLElement {
  return screen.getByRole('region', { name: en('organizations.section') });
}

async function openEditor(): Promise<HTMLElement> {
  renderProjects(<Section initial={HELD} />, { path: `/projects/${PROJECT_ID}` });
  await userEvent.click(within(section()).getByRole('button', { name: core('common.inlineEdit.edit', { field: en('organizations.section') }) }));
  return section();
}

async function addBeta(region: HTMLElement): Promise<void> {
  await userEvent.click(within(region).getByRole('combobox', { name: en('field.organizations') }));
  await userEvent.click(await screen.findByRole('option', { name: /^Beta/ }));
}

const save = (region: HTMLElement): Promise<void> =>
  userEvent.click(within(region).getByRole('button', { name: core('common.action.save') }));

describe('ProjectOrganizations', () => {
  it('adds, sets a role and removes in one draft, says who will not see the project, and saves the whole set once', async () => {
    const region = await openEditor();
    expect(within(region).queryByText(en('organizations.addedNotice'))).toBeNull();
    await addBeta(region);
    // Positive control for the notice: it comes with the Organization added, naming nobody.
    expect(within(region).getByText(en('organizations.addedNotice'))).toBeTruthy();
    await userEvent.selectOptions(
      await within(region).findByLabelText(en('organizations.roleOf', { name: 'Beta' })),
      ORGANIZATION_ROLE_INSTALLER,
    );
    // The archived role Acme holds stays offered to Acme alone, said to be archived.
    const acme = within(region).getByLabelText(en('organizations.roleOf', { name: 'Acme' }));
    expect((acme as HTMLSelectElement).value).toBe(ORGANIZATION_ROLE_RETIRED);
    const beta = within(region).getByLabelText(en('organizations.roleOf', { name: 'Beta' }));
    expect(within(beta).queryByRole('option', { name: en('organizations.roleArchivedKept', { role: 'Surveyor' }) })).toBeNull();
    await userEvent.click(within(region).getByRole('button', { name: en('field.organizationsRemove', { name: 'Gamma' }) }));
    putSpy.mockResolvedValue({
      data: detail({
        configurationVersion: 5,
        organizations: [
          HELD.organizations[0]!,
          { id: BETA_ID, name: 'Beta', role: { id: ORGANIZATION_ROLE_INSTALLER, name: 'Installer', archived: false } },
        ],
      }),
    });
    await save(region);

    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(putSpy).toHaveBeenCalledWith(PUT, {
      organizationIds: [ORGANIZATION_ID, BETA_ID],
      roles: [
        { organizationId: ORGANIZATION_ID, roleId: ORGANIZATION_ROLE_RETIRED },
        { organizationId: BETA_ID, roleId: ORGANIZATION_ROLE_INSTALLER },
      ],
      configurationVersion: 4,
    });
    expect(await within(region).findByText('Installer')).toBeTruthy();
    expect(within(region).queryByText('Gamma')).toBeNull();
  });

  it('a refusal keeps the draft, says why where the focus lands, and sends nothing else', async () => {
    const region = await openEditor();
    await addBeta(region);
    await userEvent.click(within(region).getByRole('button', { name: en('field.organizationsRemove', { name: 'Gamma' }) }));
    putSpy.mockRejectedValue(
      new ApiError(409, {
        error: { code: 'PROJECT_ORGANIZATION_IN_USE', message: 'A record of this organization is linked to the project.' },
      }),
    );
    await save(region);

    const lookup = within(region).getByRole('combobox', { name: en('field.organizations') });
    expect(await within(region).findByText('A record of this organization is linked to the project.')).toBeTruthy();
    await waitFor(() => expect(lookup).toHaveFocus());
    expect(lookup).toHaveAttribute('aria-invalid', 'true');
    expect(within(region).getByRole('button', { name: en('field.organizationsRemove', { name: 'Beta' }) })).toBeTruthy();
    expect(within(region).queryByRole('button', { name: en('field.organizationsRemove', { name: 'Gamma' }) })).toBeNull();
    expect(getSpy).not.toHaveBeenCalledWith(`/api/v1/admin/projects/${PROJECT_ID}`);
  });

  it('somebody else saving first: rereads, puts only this editor\'s own change onto their set, says so, and saves against the reread version', async () => {
    // Meanwhile somebody added Beta as installer and removed Gamma; this editor gives Gamma and Acme a role.
    reread = detail({
      configurationVersion: 5,
      organizations: [
        HELD.organizations[0]!,
        { id: BETA_ID, name: 'Beta', role: { id: ORGANIZATION_ROLE_INSTALLER, name: 'Installer', archived: false } },
      ],
    });
    const region = await openEditor();
    await userEvent.selectOptions(
      await within(region).findByLabelText(en('organizations.roleOf', { name: 'Gamma' })),
      ORGANIZATION_ROLE_DESIGNER,
    );
    await userEvent.selectOptions(within(region).getByLabelText(en('organizations.roleOf', { name: 'Acme' })), ORGANIZATION_ROLE_DESIGNER);
    putSpy.mockRejectedValueOnce(
      new ApiError(409, { error: { code: 'PROJECT_CHANGED', message: 'The project has changed.' } }),
    );
    await save(region);
    // Gamma, whose role this editor changed, was removed by them: it is named rather than vanishing unsaid.
    expect(
      await within(region).findByText(
        `${en('organizations.conflictMerged')} ${en('organizations.conflictRemoved', { names: 'Gamma' })}`,
      ),
    ).toBeTruthy();
    expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/projects/${PROJECT_ID}`);
    // Their Organization and its role are on screen; the one they removed is not brought back.
    expect((within(region).getByLabelText(en('organizations.roleOf', { name: 'Beta' })) as HTMLSelectElement).value).toBe(
      ORGANIZATION_ROLE_INSTALLER,
    );
    expect(within(region).queryByLabelText(en('organizations.roleOf', { name: 'Gamma' }))).toBeNull();
    expect((within(region).getByLabelText(en('organizations.roleOf', { name: 'Acme' })) as HTMLSelectElement).value).toBe(
      ORGANIZATION_ROLE_DESIGNER,
    );

    putSpy.mockResolvedValueOnce({ data: reread });
    await save(region);
    expect(putSpy).toHaveBeenLastCalledWith(PUT, {
      organizationIds: [ORGANIZATION_ID, BETA_ID],
      roles: [
        { organizationId: ORGANIZATION_ID, roleId: ORGANIZATION_ROLE_DESIGNER },
        { organizationId: BETA_ID, roleId: ORGANIZATION_ROLE_INSTALLER },
      ],
      configurationVersion: 5,
    });
  });

  it('where both changed the same role, shows this editor\'s own value and says the decision is theirs', async () => {
    reread = detail({
      configurationVersion: 5,
      organizations: [
        HELD.organizations[0]!,
        { id: GAMMA_ID, name: 'Gamma', role: { id: ORGANIZATION_ROLE_INSTALLER, name: 'Installer', archived: false } },
      ],
    });
    const region = await openEditor();
    await userEvent.selectOptions(
      await within(region).findByLabelText(en('organizations.roleOf', { name: 'Gamma' })),
      ORGANIZATION_ROLE_DESIGNER,
    );
    putSpy.mockRejectedValueOnce(
      new ApiError(409, { error: { code: 'PROJECT_CHANGED', message: 'The project has changed.' } }),
    );
    await save(region);
    expect(await within(region).findByText(en('organizations.conflictContested', { names: 'Gamma' }))).toBeTruthy();
    expect((within(region).getByLabelText(en('organizations.roleOf', { name: 'Gamma' })) as HTMLSelectElement).value).toBe(
      ORGANIZATION_ROLE_DESIGNER,
    );
  });

  it('a version that moves under the open draft does not move the draft: the save is held to the version it was opened from', async () => {
    // Another inline save on the Overview, while this editor is open, puts a newer Project on screen.
    let move: (next: ProjectDetail) => void = () => undefined;
    function Moving(): ReactElement {
      const [project, setProject] = useState(HELD);
      move = setProject;
      return <ProjectOrganizations project={project} onChange={setProject} />;
    }
    renderProjects(<Moving />, { path: `/projects/${PROJECT_ID}` });
    await userEvent.click(within(section()).getByRole('button', { name: core('common.inlineEdit.edit', { field: en('organizations.section') }) }));
    const region = section();
    await userEvent.selectOptions(
      await within(region).findByLabelText(en('organizations.roleOf', { name: 'Gamma' })),
      ORGANIZATION_ROLE_DESIGNER,
    );
    act(() =>
      move(
        detail({
          ...HELD,
          configurationVersion: 5,
          organizations: [
            ...HELD.organizations,
            { id: BETA_ID, name: 'Beta', role: { id: ORGANIZATION_ROLE_INSTALLER, name: 'Installer', archived: false } },
          ],
        }),
      ),
    );
    putSpy.mockResolvedValueOnce({ data: reread });
    await save(region);
    expect(putSpy).toHaveBeenCalledWith(PUT, {
      organizationIds: [ORGANIZATION_ID, GAMMA_ID],
      roles: [
        { organizationId: ORGANIZATION_ID, roleId: ORGANIZATION_ROLE_RETIRED },
        { organizationId: GAMMA_ID, roleId: ORGANIZATION_ROLE_DESIGNER },
      ],
      configurationVersion: 4,
    });
  });

  it('a role archived meanwhile: the refusal keeps the draft and the roles are read again, so it is no longer offered', async () => {
    const region = await openEditor();
    await userEvent.selectOptions(
      await within(region).findByLabelText(en('organizations.roleOf', { name: 'Gamma' })),
      ORGANIZATION_ROLE_DESIGNER,
    );
    const archivedSince = ORGANIZATION_ROLES.map((role) =>
      role.id === ORGANIZATION_ROLE_DESIGNER ? { ...role, archivedAt: '2026-12-01T00:00:00.000Z' } : role,
    );
    const listed = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === '/api/v1/admin/projects/organization-roles' ? Promise.resolve({ data: archivedSince }) : listed(path),
    );
    putSpy.mockRejectedValueOnce(
      new ApiError(422, { error: { code: 'PROJECT_ORGANIZATION_ROLE_INVALID', message: 'Choose an organization role from the list.' } }),
    );
    await save(region);
    expect(await within(region).findByText('Choose an organization role from the list.')).toBeTruthy();
    const gamma = within(region).getByLabelText(en('organizations.roleOf', { name: 'Gamma' }));
    await waitFor(() => expect(within(gamma).queryByRole('option', { name: 'Designer' })).toBeNull());
    expect(within(gamma).getByRole('option', { name: 'Installer' })).toBeTruthy();
    // The rest of the draft stays: Acme keeps the archived role it holds.
    expect((within(region).getByLabelText(en('organizations.roleOf', { name: 'Acme' })) as HTMLSelectElement).value).toBe(
      ORGANIZATION_ROLE_RETIRED,
    );
    expect(getSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/projects/organization-roles')).toHaveLength(2);
  });

  it('a role archived meanwhile never clears the role an Organization holds: the choice falls back to it', async () => {
    const holding = detail({
      configurationVersion: 4,
      organizations: [
        { id: GAMMA_ID, name: 'Gamma', role: { id: ORGANIZATION_ROLE_INSTALLER, name: 'Installer', archived: false } },
      ],
    });
    renderProjects(<Section initial={holding} />, { path: `/projects/${PROJECT_ID}` });
    await userEvent.click(within(section()).getByRole('button', { name: core('common.inlineEdit.edit', { field: en('organizations.section') }) }));
    const region = section();
    await userEvent.selectOptions(
      await within(region).findByLabelText(en('organizations.roleOf', { name: 'Gamma' })),
      ORGANIZATION_ROLE_DESIGNER,
    );
    const archivedSince = ORGANIZATION_ROLES.map((role) =>
      role.id === ORGANIZATION_ROLE_DESIGNER ? { ...role, archivedAt: '2026-12-01T00:00:00.000Z' } : role,
    );
    const listed = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === '/api/v1/admin/projects/organization-roles' ? Promise.resolve({ data: archivedSince }) : listed(path),
    );
    putSpy.mockRejectedValueOnce(
      new ApiError(422, { error: { code: 'PROJECT_ORGANIZATION_ROLE_INVALID', message: 'Choose an organization role from the list.' } }),
    );
    await save(region);
    expect(await within(region).findByText('Choose an organization role from the list.')).toBeTruthy();
    const gamma = within(region).getByLabelText(en('organizations.roleOf', { name: 'Gamma' }));
    await waitFor(() => expect(within(gamma).queryByRole('option', { name: 'Designer' })).toBeNull());
    expect((gamma as HTMLSelectElement).value).toBe(ORGANIZATION_ROLE_INSTALLER);

    putSpy.mockResolvedValueOnce({ data: holding });
    await save(region);
    expect(putSpy).toHaveBeenLastCalledWith(PUT, {
      organizationIds: [GAMMA_ID],
      roles: [{ organizationId: GAMMA_ID, roleId: ORGANIZATION_ROLE_INSTALLER }],
      configurationVersion: 4,
    });
  });

  it('somebody else saving first with a role created meanwhile: the roles are read again, so it is shown as it is sent', async () => {
    const FITTER = '00000000-0000-4000-8000-000000000f24';
    const created = [...ORGANIZATION_ROLES, { ...ORGANIZATION_ROLES[0]!, id: FITTER, code: 'fitter', label: 'Fitter', defaultName: 'Fitter', name: { en: 'Fitter' }, position: 3 }];
    reread = detail({
      configurationVersion: 5,
      organizations: [
        ...HELD.organizations,
        { id: BETA_ID, name: 'Beta', role: { id: FITTER, name: 'Fitter', archived: false } },
      ],
    });
    const region = await openEditor();
    await userEvent.selectOptions(
      await within(region).findByLabelText(en('organizations.roleOf', { name: 'Gamma' })),
      ORGANIZATION_ROLE_DESIGNER,
    );
    const listed = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === '/api/v1/admin/projects/organization-roles' ? Promise.resolve({ data: created }) : listed(path),
    );
    putSpy.mockRejectedValueOnce(
      new ApiError(409, { error: { code: 'PROJECT_CHANGED', message: 'The project has changed.' } }),
    );
    await save(region);
    expect(await within(region).findByText(en('organizations.conflictMerged'))).toBeTruthy();
    const beta = within(region).getByLabelText(en('organizations.roleOf', { name: 'Beta' }));
    await waitFor(() => expect(within(beta).getByRole('option', { name: 'Fitter' })).toBeTruthy());
    expect((beta as HTMLSelectElement).value).toBe(FITTER);
    expect(getSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/projects/organization-roles')).toHaveLength(2);
  });

  it('the notice about who will not see the project is said through a live region mounted before it has text', async () => {
    const region = await openEditor();
    const live = within(region).getByTestId('organizations-added-notice');
    expect(live).toHaveAttribute('role', 'status');
    expect(live.textContent).toBe('');
    await addBeta(region);
    expect(within(region).getByTestId('organizations-added-notice')).toBe(live);
    expect(live.textContent).toBe(en('organizations.addedNotice'));
  });

  it('adding or removing an Organization gives the focus back to the search field, so Escape still cancels', async () => {
    const region = await openEditor();
    const lookup = within(region).getByRole('combobox', { name: en('field.organizations') });
    await addBeta(region);
    await waitFor(() => expect(lookup).toHaveFocus());
    await userEvent.click(within(region).getByRole('button', { name: en('field.organizationsRemove', { name: 'Beta' }) }));
    await waitFor(() => expect(lookup).toHaveFocus());
    // The focus comes back without opening the list, which at 320 px would cover the form.
    expect(lookup).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).toBeNull();
    // So one Escape cancels the edit.
    await userEvent.keyboard('{Escape}');
    expect(within(region).queryByRole('combobox', { name: en('field.organizations') })).toBeNull();
  });

  it('the search field still opens by click, by typing and by the arrow keys', async () => {
    const region = await openEditor();
    const lookup = within(region).getByRole('combobox', { name: en('field.organizations') });
    await userEvent.click(lookup);
    expect(lookup).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    expect(lookup).toHaveAttribute('aria-expanded', 'false');
    await userEvent.keyboard('{ArrowDown}');
    expect(lookup).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    await userEvent.type(lookup, 'Be');
    expect(lookup).toHaveAttribute('aria-expanded', 'true');
  });

  it('says no role at no Organization when the operator keeps no Organization roles at all', async () => {
    const listed = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === '/api/v1/admin/projects/organization-roles' ? Promise.resolve({ data: [] }) : listed(path),
    );
    renderProjects(<Section initial={detail({ organizations: [{ id: GAMMA_ID, name: 'Gamma', role: null }] })} />, {
      path: `/projects/${PROJECT_ID}`,
    });
    const region = section();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/projects/organization-roles'));
    await waitFor(() => expect(within(region).queryByText(en('organizations.noRole'))).toBeNull());
    expect(within(region).getByText('Gamma')).toBeTruthy();
  });

  it('lets a long unbroken name shrink at 320 px rather than push Save, the role choice and the remove button off screen', async () => {
    const region = await openEditor();
    const chip = within(region).getByRole('button', { name: en('field.organizationsRemove', { name: 'Gamma' }) }).closest('li')!;
    expect(chip.className.split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'max-w-full']));
    expect(within(chip).getByText('Gamma').className.split(' ')).toContain('min-w-0');
    const choices = within(region).getByRole('group', { name: en('organizations.rolesLegend') });
    expect(choices.className.split(' ')).toContain('min-w-0');
  });

  it('a reader sees each Organization with its role, the archived one said to be archived, and no control', async () => {
    renderProjects(<Section initial={{ ...HELD, permissions: { canWrite: false, canConfigure: false } }} />, {
      path: `/projects/${PROJECT_ID}`,
      permissions: ['projects:read'],
    });
    const region = section();
    expect(within(region).getByText(en('organizations.roleArchived', { role: 'Surveyor' }))).toBeTruthy();
    expect(await within(region).findByText(en('organizations.noRole'))).toBeTruthy();
    expect(within(region).queryByRole('button')).toBeNull();
  });
});
