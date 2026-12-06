/**
 * `specs/193-admin-form-extensions/` T030 (FR-002, FR-012, FR-031; SC-003,
 * SC-005) — the `admin-forms` analysis: one red case per finding code in
 * `contracts/field-slots.md` §6, and its findings under shuffled registration.
 * The §5 layout is `formLayout` in `@endora-commerce/contracts` (D-300.14),
 * whose own test runs the vectors.
 *
 * Every case enters at the top of the analysis (issue #130): an admin layer and
 * a host screen as **source text**, through the readers a real run uses, and a
 * manifest as the value an import of it yields. A fixture handing the
 * classifier pre-read slots would prove the classifier and leave the readers
 * above it unproven.
 */
import { describe, expect, it } from 'vitest';

import {
  ADMIN_FORMS_REMEDIES,
  adminFormsExitCode,
  adminFormsFindings,
  formRenderSitesIn,
  formsModuleFromManifest,
  judgeAdminForms,
  readAdminLayerForms,
  readManifestForms,
  resolveFormRenders,
  type AdminFormsFinding,
  type AdminFormsFindingKind,
  type FormsGrant,
  type FormsLayer,
  type FormsModule,
} from './admin-forms.js';
import type { ModuleOrigin } from '@endora-commerce/contracts';

// ---------------------------------------------------------------------------
// Fixture: an owner with a field set and two forms, as manifests and sources
// ---------------------------------------------------------------------------

const ORGANIZATION_SET = {
  id: 'organization',
  ownerModuleId: 'organizations',
  fields: [
    { key: 'name', type: 'string', required: true, accepts: ['label'] },
    { key: 'taxId', type: 'string', required: true, accepts: ['label', 'behaviour'], deprecatedAliases: [{ key: 'nip', since: '0.113.0' }] },
    { key: 'parentId', type: 'reference', required: false, accepts: ['label', 'hidden'] },
    { key: 'registeredAddress', type: 'composite', required: true, accepts: ['label'] },
  ],
};
const CREATE_FORM = {
  id: 'organization.create',
  fieldSet: 'organization',
  mode: 'create',
  sections: [
    { key: 'identity', keys: ['name', 'taxId', 'parentId'] },
    { key: 'address', keys: ['registeredAddress'] },
  ],
};
const EDIT_FORM = {
  id: 'organization.edit',
  fieldSet: 'organization',
  mode: 'edit',
  sections: [{ key: 'identity', keys: ['name', 'taxId', 'parentId'] }],
};

const ORGANIZATIONS_MANIFEST = {
  id: 'organizations',
  dependencies: [],
  fieldSets: [ORGANIZATION_SET],
  adminForms: [CREATE_FORM, EDIT_FORM],
};

/** The host screen that renders both forms, through the contracts constant. */
const ORGANIZATION_HOST = `
import { ORGANIZATION_FORMS } from '@endora-commerce/contracts';
import { DeclaredFormProvider } from '@endora-commerce/admin-kit/forms';

export function OrganizationForm({ mode }: { mode: 'create' | 'edit' }) {
  return (
    <DeclaredFormProvider form={mode === 'create' ? ORGANIZATION_FORMS.create : ORGANIZATION_FORMS.edit} values={{}}>
      <span />
    </DeclaredFormProvider>
  );
}
`;

/** What `import('@endora-commerce/contracts')` would answer for the host above. */
const CONTRACTS_EXPORTS: Record<string, unknown> = {
  ORGANIZATION_FORMS: { create: CREATE_FORM, edit: EDIT_FORM },
};

async function importer(specifier: string): Promise<unknown> {
  if (specifier === '@endora-commerce/contracts') return CONTRACTS_EXPORTS;
  throw new Error(`no module ${specifier}`);
}

function layerSource(fields: string, controls = '', behaviours = ''): string {
  return `
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';

const ANCHOR = 'taxId';

export const contributions: AdminContributions = {
  fields: [${fields}],
  ${controls === '' ? '' : `controls: [${controls}],`}
  ${behaviours === '' ? '' : `fieldBehaviours: [${behaviours}],`}
};
`;
}

const ERP_SLOT = `{
    fieldSet: 'organization',
    key: 'erpCode',
    type: 'string',
    anchor: { field: ANCHOR, position: 'after' },
    weight: 10,
    labelKey: 'fields.erpCode',
    component: () => import('./ErpCode.js'),
  }`;

interface Fixture {
  readonly manifests?: Readonly<Record<string, Record<string, unknown>>>;
  readonly layers?: Readonly<Record<string, string>>;
  readonly hosts?: Readonly<Record<string, string>>;
  /** Each module's trust tier; absent: `core`, the tier of a module this repository ships. */
  readonly origins?: Readonly<Record<string, ModuleOrigin>>;
  readonly grants?: Readonly<Record<string, readonly FormsGrant[]>>;
}

const ERP_MANIFEST = { id: 'acme_erp', dependencies: ['organizations'] };

async function analyse(fixture: Fixture): Promise<{ findings: AdminFormsFinding[]; unreadable: string[] }> {
  const manifests = fixture.manifests ?? { organizations: ORGANIZATIONS_MANIFEST, acme_erp: ERP_MANIFEST };
  const unreadable: string[] = [];
  const modules: FormsModule[] = [];
  for (const [id, manifest] of Object.entries(manifests)) {
    const read = formsModuleFromManifest(manifest, `${id}/manifest.ts`, fixture.origins?.[id] ?? 'core');
    unreadable.push(...read.unreadable);
    if (read.module !== null) modules.push(read.module);
  }
  const layers: FormsLayer[] = [];
  for (const [id, source] of Object.entries(fixture.layers ?? {})) {
    const read = readAdminLayerForms(id, `${id}/admin/index.tsx`, source);
    unreadable.push(...read.unreadable);
    layers.push(read.layer);
  }
  const references = Object.entries(fixture.hosts ?? { 'organizations/admin/OrganizationForm.tsx': ORGANIZATION_HOST }).flatMap(
    ([file, source]) => {
      const read = formRenderSitesIn(file, source);
      unreadable.push(...read.unreadable);
      return read.references;
    },
  );
  const resolved = await resolveFormRenders(references, importer);
  unreadable.push(...resolved.unreadable);
  return {
    findings: adminFormsFindings({ modules, layers, renders: resolved.renders, ...(fixture.grants === undefined ? {} : { formOverrideGrants: fixture.grants }) }),
    unreadable,
  };
}

function kinds(findings: readonly AdminFormsFinding[], kind: AdminFormsFindingKind): AdminFormsFinding[] {
  return findings.filter((finding) => finding.kind === kind);
}

// ---------------------------------------------------------------------------
// The clean tree, so every red case below is a single change away from it
// ---------------------------------------------------------------------------

describe('the admin-forms analysis over a compliant tree', () => {
  it('reports nothing for an owner, its rendered forms and a dependent slot module', async () => {
    const { findings, unreadable } = await analyse({ layers: { acme_erp: layerSource(ERP_SLOT) } });
    expect(unreadable).toEqual([]);
    expect(findings).toEqual([]);
    expect(adminFormsExitCode(findings, unreadable)).toBe(0);
  });

  it('has a remedy for every finding code, and nothing else', () => {
    expect(Object.keys(ADMIN_FORMS_REMEDIES).sort()).toEqual(
      [
        'ambiguous-slot-order',
        'behaviour-not-accepted',
        'behaviour-not-granted',
        'control-without-declaration',
        'declaration-without-control',
        'deprecated-anchor',
        'deprecated-slot-permission',
        'duplicate-slot-key',
        'foreign-behaviour',
        'foreign-slot-anchor',
        'position-anchor-mismatch',
        'required-not-fillable',
        'slot-owner-not-a-dependency',
        'undeclared-form',
        'unknown-anchor',
        'unknown-anchor-tab',
        'unknown-field-set',
        'unknown-form',
        'unrendered-form',
        'unused-grant',
      ].sort(),
    );
  });
});

// ---------------------------------------------------------------------------
// §6 — one red case per finding code
// ---------------------------------------------------------------------------

describe('§6 refusals', () => {
  it('unknown-field-set — a slot on a field set no manifest declares', async () => {
    const { findings } = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT.replace("fieldSet: 'organization'", "fieldSet: 'organisation'")) },
    });
    const found = kinds(findings, 'unknown-field-set');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'refusal', moduleId: 'acme_erp' });
    expect(found[0]!.detail).toContain("'organisation'");
    expect(adminFormsExitCode(findings, [])).toBe(1);
  });

  it('unknown-form — a slot narrowed to a form its field set does not have', async () => {
    const { findings } = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', forms: ['organization.view'],")) },
    });
    expect(kinds(findings, 'unknown-form')).toHaveLength(1);
    expect(kinds(findings, 'unknown-form')[0]!.detail).toContain("'organization.view'");
  });

  it('unknown-anchor — a field anchor the field set does not declare, naming the declared keys', async () => {
    const { findings } = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT.replace('field: ANCHOR', "field: 'vatId'")) },
    });
    const found = kinds(findings, 'unknown-anchor');
    expect(found).toHaveLength(1);
    expect(found[0]!.detail).toContain("'vatId'");
    expect(found[0]!.detail).toContain('name, taxId, parentId, registeredAddress');
  });

  it('unknown-anchor — a declared key, or a section, a targeted form does not show', async () => {
    // `registeredAddress` is a field of the set, but `organization.edit` does not
    // show it, so a slot on every form of the set has no place in that one.
    const field = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT.replace('field: ANCHOR', "field: 'registeredAddress'")) },
    });
    expect(kinds(field.findings, 'unknown-anchor')).toHaveLength(1);
    expect(kinds(field.findings, 'unknown-anchor')[0]!.detail).toContain("'organization.edit'");
    const section = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT.replace('field: ANCHOR', "section: 'address'").replace("'after'", "'end'")) },
    });
    expect(kinds(section.findings, 'unknown-anchor')).toHaveLength(1);
    expect(kinds(section.findings, 'unknown-anchor')[0]!.detail).toContain("'organization.edit'");
    // Narrowed to the form that shows it, the same slot is placed.
    const narrowed = await analyse({
      layers: {
        acme_erp: layerSource(
          ERP_SLOT.replace('field: ANCHOR', "field: 'registeredAddress'").replace(
            "key: 'erpCode',",
            "key: 'erpCode', forms: ['organization.create'],",
          ),
        ),
      },
    });
    expect(narrowed.findings).toEqual([]);
  });

  it('unknown-anchor — own-module slots anchored in a cycle, each finding naming every member (D-300.15)', async () => {
    const cycle = [
      "{ fieldSet: 'organization', key: 'a', type: 'string', weight: 0, labelKey: 'a', anchor: { field: 'acme_erp.b', position: 'after' } }",
      "{ fieldSet: 'organization', key: 'b', type: 'string', weight: 0, labelKey: 'b', anchor: { field: 'acme_erp.c', position: 'before' } }",
      "{ fieldSet: 'organization', key: 'c', type: 'string', weight: 0, labelKey: 'c', anchor: { field: 'acme_erp.a', position: 'after' } }",
    ];
    const { findings } = await analyse({ layers: { acme_erp: layerSource(cycle.join(', ')) } });
    const found = kinds(findings, 'unknown-anchor');
    expect(found.map((finding) => finding.subject)).toEqual(['acme_erp.a', 'acme_erp.b', 'acme_erp.c']);
    for (const finding of found) {
      expect(finding.detail).toContain("the cycle of 'acme_erp.a', 'acme_erp.b', 'acme_erp.c'");
    }
  });

  it('a family member counts as shown where the form shows the family (D-300.15)', async () => {
    const product = {
      id: 'catalog',
      fieldSets: [{ id: 'product', ownerModuleId: 'catalog', fields: [{ key: 'name', required: true }, { key: 'attributeValues.*', required: false }] }],
      adminForms: [{ id: 'product.edit', fieldSet: 'product', mode: 'edit', sections: [{ key: 'attributes', keys: ['attributeValues.*'] }] }],
    };
    const slot = "{ fieldSet: 'product', key: 'swatch', type: 'string', weight: 0, labelKey: 's', anchor: { field: 'attributeValues.color', position: 'after' } }";
    const { findings } = await analyse({
      manifests: { catalog: product, acme_pim: { id: 'acme_pim', dependencies: ['catalog'] } },
      layers: { acme_pim: layerSource(slot) },
      hosts: {},
    });
    expect(kinds(findings, 'unknown-anchor')).toEqual([]);
    // Where the form does not show the family, the member is not shown either.
    const without = await analyse({
      manifests: {
        catalog: { ...product, adminForms: [{ ...product.adminForms[0], sections: [{ key: 'attributes', keys: ['name'] }] }] },
        acme_pim: { id: 'acme_pim', dependencies: ['catalog'] },
      },
      layers: { acme_pim: layerSource(slot) },
      hosts: {},
    });
    expect(kinds(without.findings, 'unknown-anchor')).toHaveLength(1);
  });

  it('foreign-slot-anchor — a slot anchored on another module’s slot', async () => {
    const other = `{
      fieldSet: 'organization', key: 'note', type: 'string', weight: 0, labelKey: 'fields.note',
      anchor: { field: 'acme_erp.erpCode', position: 'after' }, component: () => import('./Note.js'),
    }`;
    const { findings } = await analyse({
      manifests: {
        organizations: ORGANIZATIONS_MANIFEST,
        acme_erp: ERP_MANIFEST,
        acme_notes: { id: 'acme_notes', dependencies: ['organizations'] },
      },
      layers: { acme_erp: layerSource(ERP_SLOT), acme_notes: layerSource(other) },
    });
    const found = kinds(findings, 'foreign-slot-anchor');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ moduleId: 'acme_notes' });
  });

  it('position-anchor-mismatch — a field anchor with a section position', async () => {
    const { findings } = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT.replace("position: 'after'", "position: 'end'")) },
    });
    expect(kinds(findings, 'position-anchor-mismatch')).toHaveLength(1);
  });

  it('position-anchor-mismatch — a section anchor with a field position', async () => {
    const { findings } = await analyse({
      layers: {
        acme_erp: layerSource(ERP_SLOT.replace('field: ANCHOR', "section: 'identity'")),
      },
    });
    expect(kinds(findings, 'position-anchor-mismatch')).toHaveLength(1);
  });

  it('duplicate-slot-key — one module declaring one key twice on overlapping forms', async () => {
    const { findings } = await analyse({ layers: { acme_erp: layerSource(`${ERP_SLOT}, ${ERP_SLOT}`) } });
    expect(kinds(findings, 'duplicate-slot-key')).toHaveLength(1);
    // Two declarations of one key on disjoint forms are one field placed twice.
    const disjoint = await analyse({
      layers: {
        acme_erp: layerSource(
          `${ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', forms: ['organization.create'],")}, ` +
            ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', forms: ['organization.edit'],").replace(
              'field: ANCHOR',
              "field: 'name'",
            ),
        ),
      },
    });
    expect(kinds(disjoint.findings, 'duplicate-slot-key')).toEqual([]);
  });

  it('duplicate-slot-key — one key on disjoint forms whose type differs (D-300.15)', async () => {
    const onCreate = ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', forms: ['organization.create'],");
    const onEdit = (change: string) =>
      ERP_SLOT.replace("key: 'erpCode',", `key: 'erpCode', forms: ['organization.edit'], ${change}`).replace('field: ANCHOR', "field: 'name'");
    const type = await analyse({
      layers: { acme_erp: layerSource(`${onCreate}, ${onEdit('').replace("type: 'string'", "type: 'integer'")}`) },
    });
    expect(kinds(type.findings, 'duplicate-slot-key')).toHaveLength(1);
    expect(kinds(type.findings, 'duplicate-slot-key')[0]!.detail).toContain('type');
    const agreeing = await analyse({ layers: { acme_erp: layerSource(`${onCreate}, ${onEdit('')}`) } });
    expect(kinds(agreeing.findings, 'duplicate-slot-key')).toEqual([]);
  });

  it('duplicate-slot-key — no longer compares the deprecated writePermission, which nothing enforces (#2099)', async () => {
    const onCreate = ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', forms: ['organization.create'], writePermission: 'erp:write',");
    const onEdit = ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', forms: ['organization.edit'], writePermission: 'erp:admin',").replace(
      'field: ANCHOR',
      "field: 'name'",
    );
    const { findings } = await analyse({ layers: { acme_erp: layerSource(`${onCreate}, ${onEdit}`) } });
    expect(kinds(findings, 'duplicate-slot-key')).toEqual([]);
  });

  describe('deprecated-slot-permission — a contribution that still sets writePermission or readPermission (#2099)', () => {
    it('warns once per slot, naming each deprecated property, and fails nothing', async () => {
      const { findings, unreadable } = await analyse({
        layers: {
          acme_erp: layerSource(
            ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', writePermission: 'erp:write', readPermission: 'erp:read',"),
          ),
        },
      });
      const found = kinds(findings, 'deprecated-slot-permission');
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ severity: 'warning', moduleId: 'acme_erp', subject: 'acme_erp.erpCode' });
      expect(found[0]!.detail).toContain('writePermission');
      expect(found[0]!.detail).toContain('readPermission');
      expect(adminFormsExitCode(findings, unreadable)).toBe(0);
    });

    it('sees a property whose value is not a literal, and does not call the slot unreadable for it', async () => {
      const { findings, unreadable } = await analyse({
        layers: { acme_erp: layerSource(ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', readPermission: ERP_READ,")) },
      });
      expect(unreadable).toEqual([]);
      expect(kinds(findings, 'deprecated-slot-permission')).toHaveLength(1);
      expect(kinds(findings, 'deprecated-slot-permission')[0]!.detail).not.toContain('writePermission');
    });

    it('says where the code belongs instead', () => {
      expect(ADMIN_FORMS_REMEDIES['deprecated-slot-permission']).toContain('fieldSlotHook({ writePermissions })');
      expect(ADMIN_FORMS_REMEDIES['deprecated-slot-permission']).toContain('adminReads');
    });
  });

  it('slot-owner-not-a-dependency — a slot module that does not depend on the owner', async () => {
    const { findings } = await analyse({
      manifests: { organizations: ORGANIZATIONS_MANIFEST, acme_erp: { id: 'acme_erp', dependencies: [] } },
      layers: { acme_erp: layerSource(ERP_SLOT) },
    });
    const found = kinds(findings, 'slot-owner-not-a-dependency');
    expect(found).toHaveLength(1);
    expect(found[0]!.detail).toContain("'organizations'");
  });

  it('undeclared-form — a host rendering a form no manifest lists', async () => {
    const { findings } = await analyse({
      manifests: {
        organizations: { ...ORGANIZATIONS_MANIFEST, adminForms: [CREATE_FORM] },
        acme_erp: ERP_MANIFEST,
      },
    });
    const found = kinds(findings, 'undeclared-form');
    expect(found).toHaveLength(1);
    expect(found[0]!.subject).toBe('organization.edit');
  });

  it('unrendered-form — a listed form no host renders', async () => {
    const { findings } = await analyse({
      hosts: {
        'organizations/admin/OrganizationCreate.tsx': ORGANIZATION_HOST.replace(
          "mode === 'create' ? ORGANIZATION_FORMS.create : ORGANIZATION_FORMS.edit",
          'ORGANIZATION_FORMS.create',
        ),
      },
    });
    const found = kinds(findings, 'unrendered-form');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ moduleId: 'organizations', subject: 'organization.edit' });
  });

  describe('required-not-fillable — a readOnly override on a create form, with no derivation (D-300.12)', () => {
    const overriding = (overrides: string) => ({
      ...ERP_MANIFEST,
      formOverrides: overrides,
    });
    // A foreign override is a deployment's or a granted package's (D-300.2), and so is a foreign behaviour (R-13).
    const origins = { acme_erp: 'deployment', acme_tax: 'deployment' } as const;
    const run = (overrides: unknown[], behaviours = '', extraManifests: Record<string, Record<string, unknown>> = {}) =>
      analyse({
        manifests: { organizations: ORGANIZATIONS_MANIFEST, acme_erp: overriding(overrides as never), ...extraManifests },
        layers: { acme_erp: layerSource(ERP_SLOT, '', behaviours) },
        origins,
      });
    const readOnlyTaxId = { target: 'organization.taxId', readOnly: true, reason: 'The ERP owns the tax id.' };

    it('refuses a readOnly override on a core-required field of a create form', async () => {
      const { findings } = await run([readOnlyTaxId]);
      const found = kinds(findings, 'required-not-fillable');
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ severity: 'refusal', moduleId: 'acme_erp', subject: 'organization.taxId' });
      expect(found[0]!.detail).toContain("'organization.create'");
    });

    it('accepts it when a fieldBehaviours entry of the same module targets the field on that form', async () => {
      const all = await run([readOnlyTaxId], "{ target: 'organization.taxId', behaviour: () => import('./DeriveTaxId.js') }");
      expect(kinds(all.findings, 'required-not-fillable')).toEqual([]);
      const narrowed = await run(
        [readOnlyTaxId],
        "{ target: 'organization.taxId', forms: ['organization.create'], behaviour: () => import('./DeriveTaxId.js') }",
      );
      expect(kinds(narrowed.findings, 'required-not-fillable')).toEqual([]);
      const elsewhere = await run(
        [readOnlyTaxId],
        "{ target: 'organization.taxId', forms: ['organization.edit'], behaviour: () => import('./DeriveTaxId.js') }",
      );
      expect(kinds(elsewhere.findings, 'required-not-fillable')).toHaveLength(1);
    });

    it("does not count another module's derivation", async () => {
      const { findings } = await analyse({
        manifests: {
          organizations: ORGANIZATIONS_MANIFEST,
          acme_erp: overriding([readOnlyTaxId] as never),
          acme_tax: { id: 'acme_tax', dependencies: ['organizations'] },
        },
        layers: {
          acme_erp: layerSource(ERP_SLOT),
          acme_tax: layerSource('', '', "{ target: 'organization.taxId', behaviour: () => import('./D.js') }"),
        },
        origins,
      });
      expect(kinds(findings, 'required-not-fillable')).toHaveLength(1);
    });

    it('refuses it on a field made required by a tightened `required: true`', async () => {
      const { findings } = await run([
        { target: 'organization.parentId', readOnly: true, reason: 'Set by the ERP.' },
        { target: 'organization.parentId', validation: { required: true }, reason: 'Every buyer has a parent.' },
      ]);
      expect(kinds(findings, 'required-not-fillable').map((finding) => finding.subject)).toEqual(['organization.parentId']);
    });

    it('does not fire on an edit form, on a field nothing requires, or on readOnly: false', async () => {
      const edit = await run([{ ...readOnlyTaxId, forms: ['organization.edit'] }]);
      expect(kinds(edit.findings, 'required-not-fillable')).toEqual([]);
      const optional = await run([{ target: 'organization.parentId', readOnly: true, reason: 'Set by the ERP.' }]);
      expect(kinds(optional.findings, 'required-not-fillable')).toEqual([]);
      const off = await run([{ ...readOnlyTaxId, readOnly: false }]);
      expect(kinds(off.findings, 'required-not-fillable')).toEqual([]);
    });
  });

  it('control-without-declaration — an admin control no manifest declares', async () => {
    const { findings } = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT, "{ id: 'acme_erp.code', component: () => import('./Code.js') }") },
    });
    const found = kinds(findings, 'control-without-declaration');
    expect(found).toHaveLength(1);
    expect(found[0]!.subject).toBe('acme_erp.code');
  });

  it('declaration-without-control — a declared control with no component', async () => {
    const { findings } = await analyse({
      manifests: {
        organizations: ORGANIZATIONS_MANIFEST,
        acme_erp: { ...ERP_MANIFEST, inputControls: [{ id: 'acme_erp.code', outputType: 'string' }] },
      },
      layers: { acme_erp: layerSource(ERP_SLOT) },
    });
    expect(kinds(findings, 'declaration-without-control')).toHaveLength(1);
    // Declared and supplied: neither direction.
    const paired = await analyse({
      manifests: {
        organizations: ORGANIZATIONS_MANIFEST,
        acme_erp: { ...ERP_MANIFEST, inputControls: [{ id: 'acme_erp.code', outputType: 'string' }] },
      },
      layers: { acme_erp: layerSource(ERP_SLOT, "{ id: 'acme_erp.code', component: () => import('./Code.js') }") },
    });
    expect(paired.findings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Behaviours: who may contribute one, and to which field (#2098)
// ---------------------------------------------------------------------------

describe('fieldBehaviours — trust (R-13) and the invitation (field-rules.md §4, #2098)', () => {
  const VENDOR_MANIFEST = { id: 'vendor_pim', dependencies: ['organizations'] };
  const behaviour = (target: string, forms?: string) =>
    `{ target: '${target}',${forms === undefined ? '' : ` forms: ${forms},`} behaviour: () => import('./B.js') }`;
  const grant = (moduleId: string): FormsGrant => ({ moduleId, packageName: `@vendor/${moduleId}`, where: 'apps/acme/divergence.ts' });
  const behaviourFindings = (findings: readonly AdminFormsFinding[]) =>
    findings.filter((finding) => ['foreign-behaviour', 'behaviour-not-granted', 'behaviour-not-accepted', 'unused-grant'].includes(finding.kind));

  it("foreign-behaviour — a core module's behaviour on another module's field", async () => {
    const { findings } = await analyse({ layers: { acme_erp: layerSource(ERP_SLOT, '', behaviour('organization.taxId')) } });
    expect(behaviourFindings(findings)).toEqual([
      expect.objectContaining({ kind: 'foreign-behaviour', severity: 'refusal', moduleId: 'acme_erp', subject: 'organization.taxId', where: 'acme_erp/admin/index.tsx' }),
    ]);
    expect(adminFormsExitCode(findings, [])).toBe(1);
  });

  it('behaviour-not-granted — a package behaviour on a foreign field set with no grant for it', async () => {
    const manifests = { organizations: ORGANIZATIONS_MANIFEST, vendor_pim: VENDOR_MANIFEST };
    const layers = { vendor_pim: layerSource('', '', behaviour('organization.taxId')) };
    const ungranted = await analyse({ manifests, layers, origins: { vendor_pim: 'package' } });
    expect(behaviourFindings(ungranted.findings)).toEqual([
      expect.objectContaining({ kind: 'behaviour-not-granted', severity: 'refusal', moduleId: 'vendor_pim', subject: 'organization.taxId' }),
    ]);
    // A grant of another field set does not admit it.
    const elsewhere = await analyse({ manifests, layers, origins: { vendor_pim: 'package' }, grants: { product: [grant('vendor_pim')] } });
    expect(kinds(elsewhere.findings, 'behaviour-not-granted')).toHaveLength(1);
  });

  it("behaviour-not-accepted — a target whose accepts lacks 'behaviour', the owner's own field included", async () => {
    const deployment = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT, '', behaviour('organization.name')) },
      origins: { acme_erp: 'deployment' },
    });
    expect(behaviourFindings(deployment.findings)).toEqual([
      expect.objectContaining({ kind: 'behaviour-not-accepted', severity: 'refusal', moduleId: 'acme_erp', subject: 'organization.name' }),
    ]);
    const owner = await analyse({ layers: { organizations: layerSource('', '', behaviour('organization.parentId')) } });
    expect(behaviourFindings(owner.findings).map((finding) => [finding.kind, finding.moduleId])).toEqual([['behaviour-not-accepted', 'organizations']]);
  });

  it('trust is judged before the invitation: a refused core behaviour is foreign, not also unaccepted', async () => {
    const { findings } = await analyse({ layers: { acme_erp: layerSource(ERP_SLOT, '', behaviour('organization.name')) } });
    expect(behaviourFindings(findings).map((finding) => finding.kind)).toEqual(['foreign-behaviour']);
  });

  describe('passes', () => {
    it("for the field set's owner, on a field that accepts it", async () => {
      const { findings } = await analyse({ layers: { organizations: layerSource('', '', behaviour('organization.taxId')) } });
      expect(findings).toEqual([]);
    });

    it('for any module on its own slot field, a core one included, whatever the set accepts', async () => {
      const { findings } = await analyse({ layers: { acme_erp: layerSource(ERP_SLOT, '', behaviour('organization.acme_erp.erpCode')) } });
      expect(findings).toEqual([]);
    });

    it('for a deployment module on a field that accepts it', async () => {
      const { findings } = await analyse({
        layers: { acme_erp: layerSource(ERP_SLOT, '', behaviour('organization.taxId')) },
        origins: { acme_erp: 'deployment' },
      });
      expect(findings).toEqual([]);
    });

    it('for a package the deployment grants the field set', async () => {
      const { findings } = await analyse({
        manifests: { organizations: ORGANIZATIONS_MANIFEST, vendor_pim: VENDOR_MANIFEST },
        layers: { vendor_pim: layerSource('', '', behaviour('organization.taxId')) },
        origins: { vendor_pim: 'package' },
        grants: { organization: [grant('vendor_pim')] },
      });
      expect(findings).toEqual([]);
    });
  });

  describe('unused-grant — a grant no override and no behaviour of its package uses (owner ruling 2026-12-01)', () => {
    const manifests = (formOverrides: unknown[] = []) => ({ organizations: ORGANIZATIONS_MANIFEST, vendor_pim: { ...VENDOR_MANIFEST, formOverrides } });

    it('refuses it, naming the declaration file', async () => {
      const { findings } = await analyse({ manifests: manifests(), origins: { vendor_pim: 'package' }, grants: { organization: [grant('vendor_pim')] } });
      expect(behaviourFindings(findings)).toEqual([
        expect.objectContaining({ kind: 'unused-grant', severity: 'refusal', moduleId: 'vendor_pim', subject: 'organization', where: 'apps/acme/divergence.ts' }),
      ]);
    });

    it('passes a grant an override uses', async () => {
      const { findings } = await analyse({
        manifests: manifests([{ target: 'organization.parentId', labelKey: 'a.b', reason: 'PIM wording.' }]),
        origins: { vendor_pim: 'package' },
        grants: { organization: [grant('vendor_pim')] },
      });
      expect(behaviourFindings(findings)).toEqual([]);
    });

    it('passes a grant only a behaviour uses', async () => {
      const { findings } = await analyse({
        manifests: manifests(),
        layers: { vendor_pim: layerSource('', '', behaviour('organization.taxId')) },
        origins: { vendor_pim: 'package' },
        grants: { organization: [grant('vendor_pim')] },
      });
      expect(behaviourFindings(findings)).toEqual([]);
    });
  });

  describe('required-not-fillable counts only an admitted behaviour', () => {
    const readOnly = (target: string) => ({ target, readOnly: true, reason: 'Derived.' });

    it('an unaccepted derivation does not fill a read-only required field', async () => {
      const { findings } = await analyse({
        manifests: { organizations: ORGANIZATIONS_MANIFEST, acme_erp: { ...ERP_MANIFEST, formOverrides: [readOnly('organization.name')] } },
        layers: { acme_erp: layerSource(ERP_SLOT, '', behaviour('organization.name')) },
        origins: { acme_erp: 'deployment' },
      });
      expect(findings.map((finding) => [finding.kind, finding.subject])).toEqual([
        ['behaviour-not-accepted', 'organization.name'],
        ['required-not-fillable', 'organization.name'],
      ]);
    });

    it('an ungranted package derivation does not fill it, and a granted one does', async () => {
      const fixture = {
        manifests: { organizations: ORGANIZATIONS_MANIFEST, vendor_pim: { ...VENDOR_MANIFEST, formOverrides: [readOnly('organization.taxId')] } },
        layers: { vendor_pim: layerSource('', '', behaviour('organization.taxId')) },
        origins: { vendor_pim: 'package' as const },
      };
      const ungranted = await analyse(fixture);
      expect(ungranted.findings.map((finding) => finding.kind)).toEqual(['behaviour-not-granted', 'required-not-fillable']);
      const granted = await analyse({ ...fixture, grants: { organization: [grant('vendor_pim')] } });
      expect(granted.findings).toEqual([]);
    });

    it('a derivation the kit ignores — a member of a declared family — does not fill it (#2118 review)', async () => {
      // The kit renders a family as one item and never applies a behaviour to
      // it (`behaviourTarget`), so trust and `accepts` passing is not enough.
      const familySet = {
        ...ORGANIZATION_SET,
        fields: [...ORGANIZATION_SET.fields, { key: 'contacts.*', type: 'string', required: true, accepts: ['label', 'behaviour'] }],
      };
      const createForm = { ...CREATE_FORM, sections: [...CREATE_FORM.sections, { key: 'contacts', keys: ['contacts.*'] }] };
      const { findings } = await analyse({
        manifests: {
          organizations: { ...ORGANIZATIONS_MANIFEST, fieldSets: [familySet], adminForms: [createForm, EDIT_FORM] },
          acme_erp: { ...ERP_MANIFEST, formOverrides: [readOnly('organization.contacts.*')] },
        },
        layers: { acme_erp: layerSource(ERP_SLOT, '', behaviour('organization.contacts.*')) },
        origins: { acme_erp: 'deployment' },
      });
      expect(kinds(findings, 'required-not-fillable').map((finding) => finding.subject)).toEqual(['organization.contacts.*']);
    });
  });

  it('judges each deployment against its own grants, never the base of deployments once for all', () => {
    const organizations = formsModuleFromManifest(ORGANIZATIONS_MANIFEST, 'organizations').module!;
    const vendor = formsModuleFromManifest(VENDOR_MANIFEST, 'vendor_pim', 'package').module!;
    const layer = readAdminLayerForms('vendor_pim', 'vendor_pim/admin/index.js', layerSource('', '', behaviour('organization.taxId'))).layer;
    const base = { modules: [organizations, vendor], layers: [layer], renders: [], unreadable: [], files: 2 };
    const deployment = (formOverrideGrants?: Record<string, FormsGrant[]>) => ({
      modules: [],
      layers: [],
      renders: [],
      unreadable: [],
      files: 0,
      ...(formOverrideGrants === undefined ? {} : { formOverrideGrants }),
    });
    const [core, acme, other] = judgeAdminForms(
      base,
      [
        { deployment: 'acme', population: deployment({ organization: [grant('vendor_pim')], product: [grant('vendor_pim')] }) },
        { deployment: 'other', population: deployment() },
      ],
      { baseRendersJudged: false },
    );
    expect(core!.findings).toEqual([]);
    expect(acme!.findings.map((finding) => [finding.kind, finding.subject])).toEqual([['unused-grant', 'product']]);
    expect(other!.findings.map((finding) => [finding.kind, finding.moduleId])).toEqual([['behaviour-not-granted', 'vendor_pim']]);
    // A tree with no deployment is bare core, and there a package is granted nothing.
    const [bare] = judgeAdminForms(base, [], { baseRendersJudged: false });
    expect(kinds(bare!.findings, 'behaviour-not-granted')).toHaveLength(1);
  });
});

describe('placement per form, through `formLayout` (review items 1 – 3, D-300.14)', () => {
  const own = (key: string, anchor: string, forms?: string) =>
    `{ fieldSet: 'organization', key: '${key}', type: 'string', weight: 0, labelKey: '${key}', anchor: ${anchor}` +
    `${forms === undefined ? '' : `, forms: ${forms}`} }`;

  it('places a slot anchored on an own key declared separately per form, on every form', async () => {
    const { findings } = await analyse({
      layers: {
        acme_erp: layerSource(
          [
            own('a', "{ field: 'registeredAddress', position: 'after' }", "['organization.create']"),
            own('a', "{ field: 'parentId', position: 'after' }", "['organization.edit']"),
            own('b', "{ field: 'acme_erp.a', position: 'after' }"),
          ].join(', '),
        ),
      },
    });
    expect(findings).toEqual([]);
  });

  it('does not call crossed per-form own anchors a cycle, whatever the declaration order', async () => {
    const declarations = [
      own('a', "{ field: 'acme_erp.b', position: 'after' }", "['organization.create']"),
      own('b', "{ field: 'acme_erp.a', position: 'after' }", "['organization.edit']"),
      own('b', "{ section: 'identity', position: 'start' }", "['organization.create']"),
      own('a', "{ section: 'identity', position: 'end' }", "['organization.edit']"),
    ];
    for (const order of [declarations, [...declarations].reverse()]) {
      const { findings } = await analyse({ layers: { acme_erp: layerSource(order.join(', ')) } });
      expect(findings).toEqual([]);
    }
  });

  it('says a slot leading into a cycle leads into it, and lists the members without implying an order', async () => {
    const { findings } = await analyse({
      layers: {
        acme_erp: layerSource(
          [
            own('a', "{ field: 'acme_erp.b', position: 'after' }"),
            own('b', "{ field: 'acme_erp.a', position: 'after' }"),
            own('c', "{ field: 'acme_erp.a', position: 'before' }"),
          ].join(', '),
        ),
      },
    });
    const found = kinds(findings, 'unknown-anchor');
    expect(found.map((finding) => finding.subject)).toEqual(['acme_erp.a', 'acme_erp.b', 'acme_erp.c']);
    expect(found[0]!.detail).toContain("is in the cycle of 'acme_erp.a', 'acme_erp.b'");
    expect(found[2]!.detail).toContain("leads into the cycle of 'acme_erp.a', 'acme_erp.b'");
    expect(found.every((finding) => !finding.detail.includes('→'))).toBe(true);
  });
});

describe('the deployment report repeats no base finding (review item 6)', () => {
  it('matches a base finding by code, module, subject and place, not by its detail', () => {
    const base = {
      modules: [formsModuleFromManifest(ORGANIZATIONS_MANIFEST, 'organizations').module!, formsModuleFromManifest(ERP_MANIFEST, 'acme_erp').module!],
      layers: [readAdminLayerForms('acme_erp', 'acme_erp/admin/index.tsx', layerSource(ERP_SLOT.replace("key: 'erpCode',", "key: 'erpCode', forms: ['organization.view'],"))).layer],
      renders: [],
      unreadable: [],
      files: 1,
    };
    // The overlay adds a form over the set, which changes the base finding's
    // detail ("its forms: …") without changing the finding.
    const overlay = formsModuleFromManifest(
      { id: 'acme_quick', dependencies: ['organizations'], adminForms: [{ id: 'organization.quick', fieldSet: 'organization', mode: 'edit', sections: [{ key: 'q', keys: ['name'] }] }] },
      'acme_quick',
    ).module!;
    const [core, acme] = judgeAdminForms(base, [
      { deployment: 'acme', population: { modules: [overlay], layers: [], renders: [], unreadable: [], files: 1 } },
    ]);
    expect(kinds(core!.findings, 'unknown-form')).toHaveLength(1);
    expect(kinds(acme!.findings, 'unknown-form')).toEqual([]);
  });
});

describe('ambiguous-slot-order and field families (review item 7)', () => {
  const catalog = {
    id: 'catalog',
    fieldSets: [{ id: 'product', ownerModuleId: 'catalog', fields: [{ key: 'name' }, { key: 'attributeValues.*' }] }],
    adminForms: [{ id: 'product.edit', fieldSet: 'product', mode: 'edit', sections: [{ key: 'attributes', keys: ['attributeValues.*'] }] }],
  };
  const slot = (key: string, member: string) =>
    `{ fieldSet: 'product', key: '${key}', type: 'string', weight: 0, labelKey: 'k', anchor: { field: 'attributeValues.${member}', position: 'after' } }`;
  const run = (first: string, second: string) =>
    analyse({
      manifests: {
        catalog,
        acme_a: { id: 'acme_a', dependencies: ['catalog'] },
        acme_b: { id: 'acme_b', dependencies: ['catalog'] },
      },
      layers: { acme_a: layerSource(slot('one', first)), acme_b: layerSource(slot('two', second)) },
      hosts: {},
    });

  it('does not warn for equal weights on two different members of one family', async () => {
    expect(kinds((await run('color', 'size')).findings, 'ambiguous-slot-order')).toEqual([]);
  });

  it('warns for equal weights on the same member', async () => {
    expect(kinds((await run('color', 'color')).findings, 'ambiguous-slot-order')).toHaveLength(1);
  });
});

describe('§6 warnings', () => {
  it('ambiguous-slot-order — two modules, one anchor, one position, one weight; the run still passes', async () => {
    const other = ERP_SLOT.replace("key: 'erpCode'", "key: 'vatCode'");
    const { findings } = await analyse({
      manifests: {
        organizations: ORGANIZATIONS_MANIFEST,
        acme_erp: ERP_MANIFEST,
        acme_vat: { id: 'acme_vat', dependencies: ['organizations'] },
      },
      layers: { acme_erp: layerSource(ERP_SLOT), acme_vat: layerSource(other) },
    });
    const found = kinds(findings, 'ambiguous-slot-order');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning' });
    expect(found[0]!.detail).toContain('acme_erp.erpCode');
    expect(found[0]!.detail).toContain('acme_vat.vatCode');
    expect(adminFormsExitCode(findings, [])).toBe(0);
  });

  it('deprecated-anchor — an anchor naming a deprecated alias resolves to the live key, warned', async () => {
    const { findings } = await analyse({
      layers: { acme_erp: layerSource(ERP_SLOT.replace('field: ANCHOR', "field: 'nip'")) },
    });
    expect(kinds(findings, 'deprecated-anchor')).toHaveLength(1);
    expect(kinds(findings, 'deprecated-anchor')[0]!.detail).toContain("'taxId'");
    expect(kinds(findings, 'unknown-anchor')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The readers: what they cannot read is named, never skipped (issue #113)
// ---------------------------------------------------------------------------

describe('the readers', () => {
  it('names a slot it cannot read as literals rather than reading it as absent', () => {
    const read = readAdminLayerForms(
      'acme_erp',
      'acme_erp/admin/index.tsx',
      layerSource(`{ fieldSet: SET, key: 'erpCode', type: 'string', anchor: { field: 'name', position: 'after' }, weight: 0, labelKey: 'a' }`),
    );
    expect(read.layer.slots).toEqual([]);
    expect(read.unreadable).toHaveLength(1);
    expect(adminFormsExitCode([], read.unreadable)).toBe(1);
  });

  it('names a host form it cannot resolve rather than counting it as rendered', async () => {
    const read = formRenderSitesIn('x.tsx', '<DeclaredFormProvider form={pickForm()} />');
    expect(read.references).toEqual([]);
    expect(read.unreadable).toHaveLength(1);
    const unresolved = await resolveFormRenders(
      formRenderSitesIn('y.tsx', "import { MISSING } from '@endora-commerce/contracts';\n<DeclaredFormProvider form={MISSING} />")
        .references,
      importer,
    );
    expect(unresolved.renders).toEqual([]);
    expect(unresolved.unreadable).toHaveLength(1);
  });

  it('reads a compiled render site (`jsx(DeclaredFormProvider, { form })`) as one', async () => {
    const compiled =
      "import { jsx as _jsx } from 'react/jsx-runtime';\nimport { ORGANIZATION_FORMS } from '@endora-commerce/contracts';\n" +
      'export const F = () => _jsx(DeclaredFormProvider, { form: ORGANIZATION_FORMS.create });\n';
    const { renders } = await resolveFormRenders(formRenderSitesIn('f.js', compiled).references, importer);
    expect(renders.map((render) => render.formId)).toEqual(['organization.create']);
  });

  it('reads an overlay manifest’s literal declarations, and names the ones it cannot read', () => {
    const literal = readManifestForms(
      'acme_erp',
      'acme_erp/manifest.ts',
      `export const manifest = defineModuleManifest({
        id: 'acme_erp', dependencies: ['organizations'],
        inputControls: [{ id: 'acme_erp.code', outputType: 'string' }],
      });`,
    );
    expect(literal.unreadable).toEqual([]);
    expect(literal.module).toMatchObject({ moduleId: 'acme_erp', dependencies: ['organizations'], inputControls: ['acme_erp.code'] });
    const computed = readManifestForms(
      'acme_erp',
      'acme_erp/manifest.ts',
      `import { ACME_SET } from './forms.js';\nexport const manifest = { id: 'acme_erp', fieldSets: [ACME_SET] };`,
    );
    expect(computed.unreadable).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// SC-005 — the analysis under shuffled registration
// ---------------------------------------------------------------------------

describe('the analysis is deterministic under shuffled registration (SC-005)', () => {
  // The layout's own vectors, in order and shuffled, are the contracts' test
  // (`packages/contracts/src/admin-forms.layout.test.ts`, D-300.14): the
  // function is theirs. What is this package's is the analysis over it.
  it('the analysis’ findings do not depend on registration order either', async () => {
    const slots = [
      ERP_SLOT,
      ERP_SLOT.replace("key: 'erpCode'", "key: 'other'"),
    ];
    const forward = await analyse({
      manifests: {
        organizations: ORGANIZATIONS_MANIFEST,
        acme_erp: ERP_MANIFEST,
        acme_vat: { id: 'acme_vat', dependencies: ['organizations'] },
      },
      layers: { acme_erp: layerSource(slots.join(', ')), acme_vat: layerSource(ERP_SLOT.replace("key: 'erpCode'", "key: 'vat'")) },
    });
    const backward = await analyse({
      manifests: {
        acme_vat: { id: 'acme_vat', dependencies: ['organizations'] },
        acme_erp: ERP_MANIFEST,
        organizations: ORGANIZATIONS_MANIFEST,
      },
      layers: { acme_vat: layerSource(ERP_SLOT.replace("key: 'erpCode'", "key: 'vat'")), acme_erp: layerSource([...slots].reverse().join(', ')) },
    });
    expect(backward.findings).toEqual(forward.findings);
    expect(forward.findings.length).toBeGreaterThan(0);
  });
});
