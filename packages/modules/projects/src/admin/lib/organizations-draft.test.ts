import { describe, expect, it } from 'vitest';
import { organizationSetOf, rebaseOrganizationsDraft, type OrganizationsDraft } from './organizations-draft.js';

/**
 * The editor of a Project's Organizations over somebody else's save
 * (`specs/223-project-value-and-parties/` FR-028, FR-030): the draft keeps
 * the set and the version it was opened from, and on a conflict only this
 * editor's own changes — added, removed, role changed — are put onto the set
 * as it now is.
 */

const ACME = '00000000-0000-4000-8000-0000000000a1';
const BETA = '00000000-0000-4000-8000-0000000000a2';
const GAMMA = '00000000-0000-4000-8000-0000000000a3';
const DELTA = '00000000-0000-4000-8000-0000000000a4';
const DESIGNER = '00000000-0000-4000-8000-0000000000d1';
const INSTALLER = '00000000-0000-4000-8000-0000000000d2';
const SURVEYOR = '00000000-0000-4000-8000-0000000000d3';

const ref = (id: string) => ({ id, name: id, archived: false });

/** Acme as installer, Gamma without a role, at version 4. */
const OPENED = organizationSetOf({
  configurationVersion: 4,
  organizations: [
    { id: ACME, name: 'Acme', role: ref(INSTALLER) },
    { id: GAMMA, name: 'Gamma', role: null },
  ],
});

function draft(change: Partial<Pick<OrganizationsDraft, 'organizations' | 'roles'>>): OrganizationsDraft {
  return { base: OPENED, organizations: OPENED.organizations, roles: OPENED.roles, ...change };
}

describe('organizationSetOf', () => {
  it('keeps the Organizations in order, the role id of each, and the version', () => {
    expect(OPENED).toEqual({
      configurationVersion: 4,
      organizations: [
        { id: ACME, name: 'Acme' },
        { id: GAMMA, name: 'Gamma' },
      ],
      roles: { [ACME]: INSTALLER, [GAMMA]: null },
    });
  });
});

describe('rebaseOrganizationsDraft', () => {
  it("keeps what somebody else added and the role they gave, under this editor's own role change", () => {
    // This editor gives Gamma a role; meanwhile Beta was added and Acme's role changed.
    const reread = organizationSetOf({
      configurationVersion: 5,
      organizations: [
        { id: ACME, name: 'Acme', role: ref(SURVEYOR) },
        { id: GAMMA, name: 'Gamma', role: null },
        { id: BETA, name: 'Beta', role: ref(DESIGNER) },
      ],
    });
    const { draft: next, contested } = rebaseOrganizationsDraft(draft({ roles: { ...OPENED.roles, [GAMMA]: DESIGNER } }), reread);
    expect(next.base).toEqual(reread);
    expect(next.organizations.map((row) => row.id)).toEqual([ACME, GAMMA, BETA]);
    expect(next.roles).toEqual({ [ACME]: SURVEYOR, [GAMMA]: DESIGNER, [BETA]: DESIGNER });
    expect(contested).toEqual([]);
  });

  it("puts this editor's additions and removals onto the reread set, in the reread order", () => {
    const reread = organizationSetOf({
      configurationVersion: 6,
      organizations: [
        { id: DELTA, name: 'Delta', role: null },
        { id: ACME, name: 'Acme', role: ref(INSTALLER) },
        { id: GAMMA, name: 'Gamma', role: null },
      ],
    });
    const mine = draft({
      organizations: [{ id: ACME, name: 'Acme' }, { id: BETA, name: 'Beta' }],
      roles: { [ACME]: INSTALLER, [BETA]: SURVEYOR },
    });
    const { draft: next } = rebaseOrganizationsDraft(mine, reread);
    expect(next.organizations).toEqual([
      { id: DELTA, name: 'Delta' },
      { id: ACME, name: 'Acme' },
      { id: BETA, name: 'Beta' },
    ]);
    expect(next.roles).toEqual({ [DELTA]: null, [ACME]: INSTALLER, [BETA]: SURVEYOR });
    expect(next.base.configurationVersion).toBe(6);
  });

  it("shows this editor's own value where both changed the same role, and names it", () => {
    const reread = organizationSetOf({
      configurationVersion: 5,
      organizations: [
        { id: ACME, name: 'Acme', role: ref(SURVEYOR) },
        { id: GAMMA, name: 'Gamma', role: null },
      ],
    });
    const { draft: next, contested } = rebaseOrganizationsDraft(draft({ roles: { ...OPENED.roles, [ACME]: DESIGNER } }), reread);
    expect(next.roles[ACME]).toBe(DESIGNER);
    expect(contested).toEqual([ACME]);
  });

  it('does not bring back an Organization somebody else removed, even one whose role this editor changed', () => {
    const reread = organizationSetOf({
      configurationVersion: 5,
      organizations: [{ id: ACME, name: 'Acme', role: ref(INSTALLER) }],
    });
    const { draft: next, contested, removed } = rebaseOrganizationsDraft(draft({ roles: { ...OPENED.roles, [GAMMA]: DESIGNER } }), reread);
    expect(next.organizations.map((row) => row.id)).toEqual([ACME]);
    expect(next.roles).toEqual({ [ACME]: INSTALLER });
    expect(contested).toEqual([]);
    // It is named, so the role this editor chose for it does not vanish unsaid.
    expect(removed).toEqual([{ id: GAMMA, name: 'Gamma' }]);
  });

  it('names no removed Organization whose role this editor left as it was', () => {
    const reread = organizationSetOf({
      configurationVersion: 5,
      organizations: [{ id: ACME, name: 'Acme', role: ref(INSTALLER) }],
    });
    expect(rebaseOrganizationsDraft(draft({}), reread).removed).toEqual([]);
  });

  it('keeps the role somebody else gave an Organization both added, when this editor chose none', () => {
    const reread = organizationSetOf({
      configurationVersion: 5,
      organizations: [...OPENED.organizations.map((row) => ({ ...row, role: row.id === ACME ? ref(INSTALLER) : null })), { id: BETA, name: 'Beta', role: ref(DESIGNER) }],
    });
    const mine = draft({ organizations: [...OPENED.organizations, { id: BETA, name: 'Beta' }], roles: { ...OPENED.roles, [BETA]: null } });
    const { draft: next, contested } = rebaseOrganizationsDraft(mine, reread);
    expect(next.roles[BETA]).toBe(DESIGNER);
    expect(next.organizations.filter((row) => row.id === BETA)).toHaveLength(1);
    expect(contested).toEqual([]);
  });

  it('an unchanged draft over a moved version is the reread set itself', () => {
    const reread = organizationSetOf({ ...OPENED, configurationVersion: 9, organizations: [{ id: ACME, name: 'Acme', role: ref(INSTALLER) }, { id: GAMMA, name: 'Gamma', role: null }] });
    const { draft: next } = rebaseOrganizationsDraft(draft({}), reread);
    expect(next).toEqual({ base: reread, organizations: reread.organizations, roles: reread.roles });
  });
});
