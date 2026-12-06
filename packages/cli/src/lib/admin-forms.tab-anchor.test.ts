/**
 * `specs/197-universal-record-tabs/` WP-14, T100 (FR-053; research R13 2b,
 * `contracts/record-tab-participation.md` P4) — the admin-forms analysis over a
 * slot anchored to a contributed record tab.
 *
 * `{ tab, position: 'start' | 'end' }` has a place on a form only when the
 * slot's own module contributes that tab, with a literal id, to a record-tab
 * zone whose host lists the form in `RECORD_TAB_HOSTS[…].slotForms`; on every
 * other form it targets it renders nowhere, which is `unknown-anchor-tab`.
 * The layer's `zones` are read as source text, as `check:admin-zones` reads
 * them: `recordTabComponent('<zone>', factory, { tab: { id } })` and a
 * hand-written `{ zone, tab: { id } }`.
 */
import { describe, expect, it } from 'vitest';

import {
  ADMIN_FORMS_REMEDIES,
  ADMIN_FORMS_WARNINGS,
  adminFormsExitCode,
  adminFormsOverSources,
  readAdminLayerForms,
  type AdminFormsFindingKind,
} from './admin-forms.js';

const ORGANIZATIONS = {
  id: 'organizations',
  fieldSets: [{ id: 'organization', ownerModuleId: 'organizations', fields: [{ key: 'name' }, { key: 'taxId' }] }],
  adminForms: [
    { id: 'organization.create', fieldSet: 'organization', mode: 'create', sections: [{ key: 'identity', keys: ['name', 'taxId'] }] },
    { id: 'organization.edit', fieldSet: 'organization', mode: 'edit', sections: [{ key: 'identity', keys: ['name', 'taxId'] }] },
  ],
};
const CREDIT = { id: 'acme_credit', dependencies: ['organizations'] };
const NOTES = { id: 'acme_notes', dependencies: ['organizations'] };

const HOSTS = {
  'organizations/admin/Detail.tsx':
    "import { ORGANIZATION_FORMS } from '@endora-commerce/contracts';\n" +
    'export const Create = () => <DeclaredFormProvider form={ORGANIZATION_FORMS.create} />;\n' +
    'export const Detail = () => <DeclaredFormProvider form={ORGANIZATION_FORMS.edit} />;\n',
};
const EXPORTS = {
  '@endora-commerce/contracts': { ORGANIZATION_FORMS: { create: ORGANIZATIONS.adminForms[0], edit: ORGANIZATIONS.adminForms[1] } },
};

const TAB_ON_ORGANIZATION =
  "recordTabComponent('organization.detail.tabs', () => import('./Credit.js'), { tab: { id: 'acme_credit.insurance', labelKey: 'tab.insurance' }, weight: 0 })";

function slot(change: { anchor?: string; forms?: string | null; key?: string } = {}): string {
  const forms = change.forms === undefined ? "['organization.edit']" : change.forms;
  return (
    `{ fieldSet: 'organization', key: '${change.key ?? 'policy'}', type: 'string', weight: 0, labelKey: 'fields.policy', ` +
    `anchor: ${change.anchor ?? "{ tab: 'acme_credit.insurance', position: 'start' }"}, ` +
    `${forms === null ? '' : `forms: ${forms}, `}component: () => import('./Policy.js') }`
  );
}

function layer(fields: readonly string[], zones: readonly string[] = [TAB_ON_ORGANIZATION]): { file: string; source: string } {
  return {
    file: 'acme_credit/admin/index.tsx',
    source:
      "const LOCAL = 'insurance';\n" +
      'export const contributions = {\n' +
      `  zones: [${zones.join(', ')}],\n` +
      `  fields: [${fields.join(', ')}],\n` +
      '};\n',
  };
}

function analyse(
  layers: Readonly<Record<string, { file: string; source: string }>>,
  manifests: readonly unknown[] = [ORGANIZATIONS, CREDIT, NOTES],
): ReturnType<typeof adminFormsOverSources> {
  return adminFormsOverSources({ manifests, layers, hosts: HOSTS, exports: EXPORTS });
}

const count = (result: ReturnType<typeof adminFormsOverSources>, kind: AdminFormsFindingKind): number =>
  result.findings.filter((finding) => finding.kind === kind).length;

describe('a slot anchored to its module’s contributed tab', () => {
  it('is placed on a form the tab’s host lists in slotForms: no finding, nothing unreadable', () => {
    const result = analyse({ acme_credit: layer([slot()]) });
    expect(result.unreadable).toEqual([]);
    expect(result.findings).toEqual([]);
  });

  it('places an own-module slot anchored on a tab slot, and reads a hand-written zone contribution too', () => {
    const handWritten =
      "{ zone: 'organization.detail.tabs', tab: { id: 'acme_credit.insurance', labelKey: 'tab.insurance' }, weight: 0, component: () => import('./Credit.js') }";
    const result = analyse({
      acme_credit: layer([slot(), slot({ key: 'policyNote', anchor: "{ field: 'acme_credit.policy', position: 'after' }" })], [handWritten]),
    });
    expect(result.unreadable).toEqual([]);
    expect(result.findings).toEqual([]);
  });

  it('refuses `before` or `after` on a tab as position-anchor-mismatch', () => {
    const result = analyse({ acme_credit: layer([slot({ anchor: "{ tab: 'acme_credit.insurance', position: 'after' }" })]) });
    expect(count(result, 'position-anchor-mismatch')).toBe(1);
  });
});

describe('unknown-anchor-tab (FR-053)', () => {
  it('is a refusal with a remedy', () => {
    expect(ADMIN_FORMS_REMEDIES['unknown-anchor-tab']).toContain('slotForms');
    expect(ADMIN_FORMS_WARNINGS.has('unknown-anchor-tab')).toBe(false);
  });

  it('refuses a tab the module does not contribute', () => {
    const result = analyse({ acme_credit: layer([slot({ anchor: "{ tab: 'acme_credit.insurence', position: 'start' }" })]) });
    expect(count(result, 'unknown-anchor-tab')).toBe(1);
    const [finding] = result.findings;
    expect(finding).toMatchObject({ kind: 'unknown-anchor-tab', severity: 'refusal', moduleId: 'acme_credit', subject: 'acme_credit.policy' });
    expect(finding!.detail).toContain("'acme_credit.insurence'");
    expect(adminFormsExitCode(result.findings, result.unreadable)).toBe(1);
  });

  it('refuses a tab another module contributes', () => {
    const notesTab =
      "recordTabComponent('organization.detail.tabs', () => import('./Notes.js'), { tab: { id: 'acme_notes.log', labelKey: 'tab.log' }, weight: 0 })";
    const result = analyse({
      acme_credit: layer([slot({ anchor: "{ tab: 'acme_notes.log', position: 'start' }" })]),
      acme_notes: { file: 'acme_notes/admin/index.tsx', source: `export const contributions = { zones: [${notesTab}] };\n` },
    });
    expect(count(result, 'unknown-anchor-tab')).toBe(1);
  });

  it('refuses a tab on a zone whose host lists no slot forms', () => {
    const onOrder =
      "recordTabComponent('order.detail.tabs', () => import('./Credit.js'), { tab: { id: 'acme_credit.insurance', labelKey: 'tab.insurance' }, weight: 0 })";
    const result = analyse({ acme_credit: layer([slot()], [onOrder]) });
    expect(count(result, 'unknown-anchor-tab')).toBe(1);
    expect(result.findings[0]!.detail).toContain("'order.detail.tabs'");
  });

  it('refuses a slot that also targets a form the host does not list, naming the form', () => {
    const result = analyse({ acme_credit: layer([slot({ forms: null })]) });
    expect(count(result, 'unknown-anchor-tab')).toBe(1);
    // The form it is refused on is named as the one not listed; the listed one is the remedy.
    expect(result.findings[0]!.detail).toContain("does not list 'organization.create'");
    expect(result.findings[0]!.detail).toContain("narrow its forms to 'organization.edit'");
  });

  it('refuses a tab whose id is not a literal, rather than reading it as contributed', () => {
    const computed =
      "recordTabComponent('organization.detail.tabs', () => import('./Credit.js'), { tab: { id: `acme_credit.${LOCAL}`, labelKey: 'tab.insurance' }, weight: 0 })";
    const result = analyse({ acme_credit: layer([slot()], [computed]) });
    expect(count(result, 'unknown-anchor-tab')).toBe(1);
  });
});

describe('the reader', () => {
  it('reads a tab anchor and the layer’s literal record tabs', () => {
    const read = readAdminLayerForms('acme_credit', 'acme_credit/admin/index.tsx', layer([slot()]).source);
    expect(read.unreadable).toEqual([]);
    expect(read.layer.slots[0]!.anchor).toEqual({ tab: 'acme_credit.insurance', position: 'start' });
    expect(read.layer.recordTabs).toEqual([{ zone: 'organization.detail.tabs', id: 'acme_credit.insurance' }]);
  });
});
