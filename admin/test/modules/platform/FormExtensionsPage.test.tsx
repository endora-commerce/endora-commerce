import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import type { AdminFieldContribution, FormExtensionsResponse, SupportedAdminLanguage } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';
import corePl from '../../../../packages/modules/_i18n/i18n/pl.json';
import lifecycleEn from '../../../../packages/platform/src/lifecycle/i18n/en.json';
import lifecyclePl from '../../../../packages/platform/src/lifecycle/i18n/pl.json';

/**
 * `/platform/form-extensions` — `specs/193-admin-form-extensions/` T070
 * (FR-072, US7 scenarios 1 – 4, `contracts/form-extensions-screen.md` §4 – §5).
 *
 * Rendered over the **shipped** `_lifecycle` and `core` bundles in both
 * languages, so a missing or untranslated key fails here rather than rendering
 * its raw name. The read is mocked at the module boundary; the slot fields are
 * the provider's contributions and their state the presence provider's.
 */

let answer: () => Promise<FormExtensionsResponse>;
const reads = vi.fn();

vi.mock('../../../../packages/admin-shell/src/modules/platform/form-extensions-api', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../../packages/admin-shell/src/modules/platform/form-extensions-api')>();
  return {
    ...actual,
    getFormExtensions: vi.fn(() => {
      reads();
      return answer();
    }),
  };
});

const { FormExtensionsPage } = await import('../../../../packages/admin-shell/src/modules/platform/FormExtensionsPage');

const LIFECYCLE: Record<SupportedAdminLanguage, Record<string, string>> = {
  en: lifecycleEn as Record<string, string>,
  pl: lifecyclePl as Record<string, string>,
} as Record<SupportedAdminLanguage, Record<string, string>>;

const CORE: Record<SupportedAdminLanguage, Record<string, string>> = {
  en: coreEn as Record<string, string>,
  pl: corePl as Record<string, string>,
} as Record<SupportedAdminLanguage, Record<string, string>>;

/** A slot module's own bundle: its label key resolves in its namespace. */
const ACME_SLOTS: Record<SupportedAdminLanguage, Record<string, string>> = {
  en: { 'slots.erpCode.label': 'ERP code' },
  pl: { 'slots.erpCode.label': 'Kod ERP' },
} as Record<SupportedAdminLanguage, Record<string, string>>;

function bundleFor(language: SupportedAdminLanguage): Bundle {
  return { core: CORE[language], _lifecycle: LIFECYCLE[language], acme_slots: ACME_SLOTS[language] };
}

function lc(language: SupportedAdminLanguage, key: string, params: Record<string, string> = {}): string {
  const value = LIFECYCLE[language][key];
  if (value === undefined) throw new Error(`_lifecycle bundle (${language}) has no "${key}"`);
  return Object.entries(params).reduce((text, [name, replacement]) => text.replace(`{${name}}`, replacement), value);
}

const RESPONSE: FormExtensionsResponse = {
  forms: [
    {
      id: 'organization.edit',
      fieldSet: 'organization',
      mode: 'edit',
      owner: { module: 'organizations', moduleEnabled: true },
      declaredBy: { module: 'organizations', moduleEnabled: true },
      fields: [
        {
          key: 'name',
          section: 'main',
          type: 'string',
          required: true,
          accepts: ['label', 'validation'],
          overrides: [
            { module: 'acme_off', origin: 'deployment', kinds: ['help'], moduleEnabled: false },
            { module: 'form_extension_fixture', origin: 'deployment', kinds: ['label', 'validation'], moduleEnabled: true },
          ],
        },
        {
          key: 'taxId',
          section: 'main',
          type: 'string',
          required: false,
          accepts: ['validation'],
          overrides: [{ module: 'vendor_pim', origin: 'package', kinds: ['validation'], moduleEnabled: true }],
        },
        {
          key: 'website',
          section: 'contact',
          type: 'string',
          required: false,
          accepts: [],
          // A value the admin has not learned yet: shown as itself.
          overrides: [{ module: 'future', origin: 'overlay', kinds: ['colour'], moduleEnabled: true } as never],
        },
      ],
    },
    {
      id: 'opportunity.create',
      fieldSet: 'opportunity',
      mode: 'create',
      owner: { module: 'crm', moduleEnabled: false },
      declaredBy: { module: 'crm', moduleEnabled: false },
      fields: [{ key: 'title', section: 'main', type: 'string', required: true, accepts: ['label'], overrides: [] }],
    },
    {
      id: 'customer_account.edit',
      fieldSet: 'customer_account',
      mode: 'edit',
      owner: { module: 'customer_accounts', moduleEnabled: true },
      declaredBy: { module: 'customers', moduleEnabled: true },
      fields: [{ key: 'email', section: 'main', type: 'string', required: true, accepts: [], overrides: [] }],
    },
  ],
};

const component = async () => ({ default: () => null });
const slot = (value: Omit<AdminFieldContribution, 'component' | 'weight' | 'type'> & Partial<AdminFieldContribution>): AdminFieldContribution => ({
  type: 'string',
  weight: 0,
  component,
  ...value,
});

const CONTRIBUTIONS = [
  {
    moduleId: 'acme_slots',
    contributions: {
      fields: [
        slot({ fieldSet: 'organization', key: 'erpCode', anchor: { field: 'name', position: 'after' }, labelKey: 'slots.erpCode.label' }),
        // Another form of the set: not under organization.edit.
        slot({ fieldSet: 'organization', forms: ['organization.create'], key: 'onCreate', anchor: { section: 'main', position: 'end' }, labelKey: 'slots.onCreate.label' }),
        // A field set the read does not return: not shown at all.
        slot({ fieldSet: 'gadget', key: 'gizmo', anchor: { section: 'main', position: 'start' }, labelKey: 'slots.gizmo.label' }),
      ],
    },
  },
  {
    moduleId: 'acme_off_slots',
    contributions: {
      fields: [
        slot({ fieldSet: 'organization', forms: ['organization.edit'], key: 'legacyRef', type: 'integer', anchor: { section: 'contact', position: 'start' }, labelKey: 'slots.legacyRef.label' }),
      ],
    },
  },
  {
    // Not in the presence projection: not part of this deployment.
    moduleId: 'ghost',
    contributions: {
      fields: [slot({ fieldSet: 'organization', key: 'boo', anchor: { section: 'main', position: 'end' }, labelKey: 'slots.boo.label' })],
    },
  },
];

const PRESENCE = modulePresence({
  present: ['organizations', 'customer_accounts', 'customers', 'form_extension_fixture', 'vendor_pim', 'acme_slots', 'future'],
  absent: ['crm', 'acme_off', 'acme_off_slots'],
});

function renderPage(options: { language?: SupportedAdminLanguage; permissions?: readonly string[] } = {}): { container: HTMLElement } {
  const language = options.language ?? 'en';
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/platform/form-extensions']}>
        <FormExtensionsPage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: options.permissions ?? ['platform.modules.read', 'custom_fields:read'], preferredLanguage: language }),
        presence: PRESENCE,
        contributions: CONTRIBUTIONS,
      },
    ),
    bundleFor(language),
    { language },
  );
}

const formRegion = (id: string): Promise<HTMLElement> => screen.findByRole('region', { name: id });
const fieldsTable = (region: HTMLElement, language: SupportedAdminLanguage, id: string): HTMLElement =>
  within(region).getByRole('table', { name: lc(language, 'platform.formExtensions.fields.caption', { form: id }) });
const rowOf = (table: HTMLElement, key: string): HTMLElement =>
  within(table).getAllByRole('row').find((row) => within(row).queryByText(key, { selector: 'td *, td' }) !== null)!;

beforeEach(() => {
  answer = async () => RESPONSE;
  reads.mockReset();
});

describe.each(['en', 'pl'] as const)('FormExtensionsPage, %s', (language) => {
  it('lists every form in the response, with its mode, owner and declaring module (US7 scenario 1)', async () => {
    renderPage({ language });
    for (const form of RESPONSE.forms) expect(await formRegion(form.id)).toBeTruthy();
    const regions = screen.getAllByRole('region').map((region) => region.getAttribute('data-form'));
    expect(regions).toEqual(['organization.edit', 'opportunity.create', 'customer_account.edit']);
    const account = await formRegion('customer_account.edit');
    expect(within(account).getByText(lc(language, 'platform.formExtensions.mode.edit'))).toBeTruthy();
    expect(within(account).getByText('customer_accounts')).toBeTruthy();
    expect(within(account).getByText('customers')).toBeTruthy();
    // A form with nothing on it is still listed, with its fields.
    expect(within(fieldsTable(account, language, 'customer_account.edit')).getByText('email')).toBeTruthy();
  });

  it('marks a switched-off module’s override as switched off, never hidden (US7 scenario 2)', async () => {
    renderPage({ language });
    const organization = await formRegion('organization.edit');
    const name = rowOf(fieldsTable(organization, language, 'organization.edit'), 'name');
    const entries = within(name).getAllByRole('listitem');
    expect(entries.map((entry) => entry.getAttribute('data-module'))).toEqual(['acme_off', 'form_extension_fixture']);
    expect(within(entries[0]!).getByText(lc(language, 'platform.formExtensions.switchedOff'))).toBeTruthy();
    expect(within(entries[1]!).queryByText(lc(language, 'platform.formExtensions.switchedOff'))).toBeNull();
  });

  it('marks a form whose owner is off as not rendered, naming the module (US7 scenario 3)', async () => {
    renderPage({ language });
    const opportunity = await formRegion('opportunity.create');
    expect(within(opportunity).getByText(lc(language, 'platform.formExtensions.notRendered', { modules: 'crm' }))).toBeTruthy();
    expect(within(fieldsTable(opportunity, language, 'opportunity.create')).getByText('title')).toBeTruthy();
    const organization = await formRegion('organization.edit');
    expect(within(organization).queryByText(lc(language, 'platform.formExtensions.notRendered', { modules: 'organizations' }))).toBeNull();
  });

  it('labels origins and kinds through their maps, and shows an unknown value as itself', async () => {
    renderPage({ language });
    const organization = await formRegion('organization.edit');
    const table = fieldsTable(organization, language, 'organization.edit');
    const fixture = within(rowOf(table, 'name')).getAllByRole('listitem')[1]!;
    expect(within(fixture).getByText(lc(language, 'platform.formExtensions.origin.deployment'))).toBeTruthy();
    expect(fixture.textContent).toContain(lc(language, 'platform.formExtensions.kind.label'));
    expect(fixture.textContent).toContain(lc(language, 'platform.formExtensions.kind.validation'));
    const future = within(rowOf(table, 'website')).getAllByRole('listitem')[0]!;
    expect(within(future).getByText('overlay')).toBeTruthy();
    expect(future.textContent).toContain('colour');
  });

  it('says a package override is granted by the deployment, with the divergence.ts explanation', async () => {
    renderPage({ language });
    const organization = await formRegion('organization.edit');
    const pim = within(rowOf(fieldsTable(organization, language, 'organization.edit'), 'taxId')).getAllByRole('listitem')[0]!;
    expect(within(pim).getByText(lc(language, 'platform.formExtensions.origin.package'))).toBeTruthy();
    expect(within(pim).getByText(lc(language, 'platform.formExtensions.granted.label'))).toBeTruthy();
    const fixture = within(rowOf(fieldsTable(organization, language, 'organization.edit'), 'name')).getAllByRole('listitem')[1]!;
    expect(within(fixture).queryByText(lc(language, 'platform.formExtensions.granted.label'))).toBeNull();
    await userEvent.click(within(pim).getByRole('button'));
    expect(await screen.findByText(lc(language, 'platform.formExtensions.granted.help'))).toBeTruthy();
  });

  it('lists slot fields from the contributions under their form, marking a switched-off slot module (US7 scenario 4)', async () => {
    renderPage({ language });
    const organization = await formRegion('organization.edit');
    const slots = within(organization).getByRole('table', { name: lc(language, 'platform.formExtensions.slots.caption', { form: 'organization.edit' }) });
    const keys = [...slots.querySelectorAll('[data-slot]')].map((cell) => cell.getAttribute('data-slot'));
    expect(keys).toEqual(['acme_slots.erpCode', 'acme_off_slots.legacyRef']);
    const erp = within(slots).getAllByRole('row')[1]!;
    expect(within(erp).getByText(ACME_SLOTS[language]['slots.erpCode.label']!)).toBeTruthy();
    expect(within(erp).getByText(lc(language, 'platform.formExtensions.anchor.after', { field: 'name' }))).toBeTruthy();
    expect(within(erp).queryByText(lc(language, 'platform.formExtensions.switchedOff'))).toBeNull();
    const legacy = within(slots).getAllByRole('row')[2]!;
    // An unresolved label falls back to the wire key.
    expect(within(legacy).getAllByText('acme_off_slots.legacyRef').length).toBeGreaterThan(0);
    expect(within(legacy).getByText(lc(language, 'platform.formExtensions.switchedOff'))).toBeTruthy();
    expect(within(legacy).getByText(lc(language, 'platform.formExtensions.anchor.start', { section: 'contact' }))).toBeTruthy();
    // No slot table on a form with none; a contribution for another form, field set or a module not in the deployment is not shown.
    expect(within(await formRegion('opportunity.create')).queryByRole('table', { name: lc(language, 'platform.formExtensions.slots.caption', { form: 'opportunity.create' }) })).toBeNull();
    expect(screen.queryByText('acme_slots.onCreate')).toBeNull();
    expect(screen.queryByText('acme_slots.gizmo')).toBeNull();
    expect(screen.queryByText('ghost.boo')).toBeNull();
  });

  it('links to Form layout only for a holder of custom_fields:read', async () => {
    renderPage({ language });
    await formRegion('organization.edit');
    expect(screen.getByText(lc(language, 'platform.formExtensions.operatorLayer.text'))).toBeTruthy();
    expect(screen.getByRole('link', { name: lc(language, 'platform.formExtensions.operatorLayer.link') }).getAttribute('href')).toBe('/custom-fields/forms');
  });

  it('shows the operator-layer sentence without a link to an operator without custom_fields:read', async () => {
    renderPage({ language, permissions: ['platform.modules.read'] });
    await formRegion('organization.edit');
    expect(screen.getByText(lc(language, 'platform.formExtensions.operatorLayer.text'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: lc(language, 'platform.formExtensions.operatorLayer.link') })).toBeNull();
  });

  it('shows the empty state when no form is declared', async () => {
    answer = async () => ({ forms: [] });
    renderPage({ language });
    expect(await screen.findByText(lc(language, 'platform.formExtensions.empty'))).toBeTruthy();
  });

  it('shows a loading state, then the forms', async () => {
    let resolve: (value: FormExtensionsResponse) => void = () => undefined;
    answer = () => new Promise((r) => (resolve = r));
    renderPage({ language });
    expect(screen.getByRole('status').textContent).toContain(lc(language, 'platform.formExtensions.loading'));
    resolve(RESPONSE);
    expect(await formRegion('organization.edit')).toBeTruthy();
  });

  it('shows the error with a retry that asks again', async () => {
    answer = async () => {
      throw new ApiError(500, { error: { code: 'INTERNAL', message: 'The server failed.' } } as never);
    };
    renderPage({ language });
    expect(await screen.findByText('The server failed.')).toBeTruthy();
    answer = async () => RESPONSE;
    await userEvent.click(screen.getByRole('button', { name: lc(language, 'platform.formExtensions.tryAgain') }));
    expect(await formRegion('organization.edit')).toBeTruthy();
  });

  it('offers no control that writes', async () => {
    const { container } = renderPage({ language });
    await formRegion('organization.edit');
    expect(container.querySelector('form, input, select, textarea')).toBeNull();
    // The only buttons are the help tips' disclosures.
    for (const button of screen.getAllByRole('button')) expect(button.getAttribute('aria-expanded')).not.toBeNull();
  });

  it('has no axe violations', async () => {
    const { container } = renderPage({ language });
    await formRegion('organization.edit');
    await expectNoAxeViolations(container);
  });
});

describe('FormExtensionsPage refresh', () => {
  it('reads once on mount', async () => {
    renderPage();
    await formRegion('organization.edit');
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
  });
});
