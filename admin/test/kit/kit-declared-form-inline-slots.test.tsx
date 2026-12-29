import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineAdminForm, defineFieldSet, type AdminFieldContribution, type FieldSlotProps } from '@endora-commerce/contracts';
import { ApiError, AuthProvider, EffectiveFormsProvider, ModulePresenceProvider } from '@endora-commerce/admin-kit/lib';
import { DeclaredFormNotices, DeclaredFormProvider, DeclaredFormSection, useDeclaredForm } from '@endora-commerce/admin-kit/components';
import { AdminContributionsProvider } from '@endora-commerce/admin-kit/zones';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { adminSession, modulePresence } from '../helpers/render-with-session';

/**
 * `specs/193-admin-form-extensions/` T135, `contracts/field-slots.md` §3.1
 * (D-300.59): `useDeclaredForm`'s `slotSave: { mode: 'inline', save }`. A host
 * that saves each fact on its own renders each slot field as a fact — the kit's
 * `InlineEdit`:
 *
 * - display mode is **text**, formatted by the slot's `type`, or the
 *   contribution's own `display` component — never a read-only control;
 * - the editor is the slot component on the draft, wired as `FormField` wires
 *   a control; the help sits behind a help tip beside the label, and both
 *   *Edit* and the control are described by it;
 * - no client rules: the server's refusal is the sentence — every
 *   `details[]` entry of the module, joined in order, on the field that was
 *   saved; `403 FIELD_WRITE_FORBIDDEN` with the kit's permission-changed sentence;
 * - `COMMAND_EXTENSION_UNCLAIMED` (the module switched off) leaves the
 *   module-off notice in the field's place and in `DeclaredFormNotices`;
 * - a `409` keeps the draft (the host's draft handling).
 *
 * Without `slotSave`, slots fold into the host's one request
 * (`kit-declared-form.test.tsx`).
 */

const FIELD_SET = defineFieldSet({
  id: 'organization',
  ownerModuleId: 'organizations',
  fields: [{ key: 'name', type: 'string', required: true, accepts: ['label'] }],
});
const FORM = defineAdminForm({ id: 'organization.edit', fieldSet: 'organization', mode: 'edit', sections: [{ key: 'identity', keys: ['name'] }] });

function ErpCode(props: FieldSlotProps<string>): ReactNode {
  return <Input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

function Badge(props: { value: unknown }): ReactNode {
  return <strong>ERP #{String(props.value)}</strong>;
}

const slot = (contribution: Partial<AdminFieldContribution> & Pick<AdminFieldContribution, 'key' | 'labelKey'>): AdminFieldContribution => ({
  fieldSet: 'organization',
  type: 'string',
  weight: 0,
  anchor: { field: 'name', position: 'after' },
  component: () => Promise.resolve({ default: ErpCode }),
  ...contribution,
});

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const core = read('../packages/modules/_i18n/i18n/en.json');
const lifecycle = read('../packages/platform/src/lifecycle/i18n/en.json');
const bundle = {
  core,
  _lifecycle: lifecycle,
  acme_erp: { 'slot.code': 'ERP code', 'slot.codeHelp': 'From the ERP.', 'slot.credit': 'Credit limit', 'slot.vip': 'VIP', 'slot.badge': 'ERP badge' },
};
const edit = (field: string): string => core['common.inlineEdit.edit']!.replace('{field}', field);

const save = vi.fn<(moduleId: string, key: string, value: unknown) => Promise<void>>();

function Host(props: { readonly inline: boolean; readonly extensions: Record<string, Record<string, unknown>> | null; readonly extensionsFailed?: boolean }): ReactNode {
  const [extensions, setExtensions] = useState(props.extensions);
  const declared = useDeclaredForm({
    form: FORM,
    fieldSet: FIELD_SET,
    recordId: 'org-1',
    values: { name: 'Acme' },
    initialValues: { name: 'Acme' },
    onChange: () => undefined,
    extensions,
    ...(props.extensionsFailed === true ? { extensionsFailed: true } : {}),
    ...(props.inline
      ? {
          slotSave: {
            mode: 'inline' as const,
            save: async (moduleId: string, key: string, value: unknown): Promise<void> => {
              await save(moduleId, key, value);
              // The host takes the slot values from the write's answer.
              setExtensions((current) => ({ ...current, [moduleId]: { ...current?.[moduleId], [key]: value } }));
            },
          },
        }
      : {}),
    render: { name: { label: 'Name', input: (p) => <Input {...p.control} value={String(p.value ?? '')} readOnly onChange={(): void => undefined} /> } },
  });
  return (
    <DeclaredFormProvider form={FORM} declared={declared}>
      <section aria-label="notices">
        <DeclaredFormNotices />
      </section>
      <DeclaredFormSection section="identity" />
    </DeclaredFormProvider>
  );
}

const CODE = slot({ key: 'code', labelKey: 'slot.code', helpKey: 'slot.codeHelp' });

function mount(options: { inline?: boolean; slots?: AdminFieldContribution[]; extensions?: Record<string, Record<string, unknown>> | null; extensionsFailed?: boolean } = {}): void {
  render(
    <TranslationProvider language="en" initialBundle={bundle}>
      <AuthProvider initial={adminSession({ permissions: ['*'] })}>
        <ModulePresenceProvider initial={modulePresence({ present: ['organizations', 'acme_erp'] })}>
          <AdminContributionsProvider entries={[{ moduleId: 'acme_erp', contributions: { fields: options.slots ?? [CODE] } }]}>
            <EffectiveFormsProvider initial={{ forms: [] }}>
              <Host
                inline={options.inline ?? true}
                extensions={options.extensions === undefined ? { acme_erp: { code: 'E-0' } } : options.extensions}
                extensionsFailed={options.extensionsFailed ?? false}
              />
            </EffectiveFormsProvider>
          </AdminContributionsProvider>
        </ModulePresenceProvider>
      </AuthProvider>
    </TranslationProvider>,
  );
}

const pencil = (label = 'ERP code'): Promise<HTMLElement> => screen.findByRole('button', { name: edit(label) });
const saveButton = (): HTMLElement => screen.getByRole('button', { name: core['common.action.save']! });
const refused = (status: number, code: string, details: unknown[]): ApiError =>
  new ApiError(status, { error: { code, message: 'Refused.', requestId: 'r', details } } as never);

beforeEach(() => {
  save.mockReset();
  save.mockResolvedValue(undefined);
});

describe('slotSave inline — a slot field edited like a fact (T135, §3.1)', () => {
  it('shows the stored value as text, never a read-only control, with its help behind a tip that describes Edit', async () => {
    mount();
    const button = await pencil();
    expect(screen.getByText('E-0')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'ERP code' })).toBeNull();
    expect(screen.queryByDisplayValue('E-0')).toBeNull();
    expect(button).toHaveAccessibleDescription('From the ERP.');
    expect(screen.getByRole('button', { name: /More information.*ERP code/u })).toBeInTheDocument();
  });

  it('formats a value by its type: a locale number, the bundle’s yes, an em dash for none', async () => {
    mount({
      slots: [slot({ key: 'credit', labelKey: 'slot.credit', type: 'decimal' }), slot({ key: 'vip', labelKey: 'slot.vip', type: 'boolean' }), CODE],
      extensions: { acme_erp: { credit: 12500.5, vip: true } },
    });
    await pencil('Credit limit');
    expect(screen.getByText('12,500.5')).toBeInTheDocument();
    expect(screen.getByText(core['customFields.value.yes']!)).toBeInTheDocument();
    // `code` holds nothing: the kit's empty fact — a dash hidden from assistive technology, and "not set" said.
    expect(screen.getByText('—')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText(core['common.inlineEdit.notSet']!)).toHaveClass('sr-only');
  });

  it('renders a contribution’s own display component in display mode', async () => {
    mount({ slots: [slot({ key: 'badge', labelKey: 'slot.badge', display: () => Promise.resolve({ default: Badge }) })], extensions: { acme_erp: { badge: 7 } } });
    expect(await screen.findByText('ERP #7')).toBeInTheDocument();
  });

  it('edits a draft in the slot component, wired and described as a fact’s control, and saves it alone', async () => {
    mount();
    await userEvent.click(await pencil());
    const input = await screen.findByRole('textbox', { name: 'ERP code' });
    expect(input).not.toHaveAttribute('readonly');
    expect(input).toHaveAccessibleDescription('From the ERP.');
    fireEvent.change(input, { target: { value: 'E-2' } });
    await userEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledWith('acme_erp', 'code', 'E-2'));
    expect(await pencil()).toBeInTheDocument();
    expect(screen.getByText('E-2')).toBeInTheDocument();
  });

  it('drops the draft on Cancel and sends nothing', async () => {
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByRole('textbox', { name: 'ERP code' }), { target: { value: 'E-9' } });
    await userEvent.click(screen.getByRole('button', { name: core['common.action.cancel']! }));
    expect(await screen.findByText('E-0')).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it('runs no client rule: an empty value is the server’s to judge', async () => {
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByRole('textbox', { name: 'ERP code' }), { target: { value: '' } });
    await userEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledWith('acme_erp', 'code', ''));
  });

  it('joins every details[] entry of the module in order on the saved field — a cross-key entry included — and keeps the draft', async () => {
    save.mockRejectedValue(
      refused(422, 'FIELD_SLOT_INPUT_INVALID', [
        { path: 'extensions.acme_erp.code', issue: 'Use the ERP format.', message: 'Use the ERP format.' },
        { path: 'extensions.acme_erp.credit', issue: 'The code needs a credit limit first.', message: 'The code needs a credit limit first.' },
      ]),
    );
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByRole('textbox', { name: 'ERP code' }), { target: { value: 'bad' } });
    await userEvent.click(saveButton());
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('Use the ERP format. The code needs a credit limit first.'));
    const input = screen.getByRole('textbox', { name: 'ERP code' });
    expect(input).toHaveValue('bad');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    // The help first, then the error.
    expect(input).toHaveAccessibleDescription(/^From the ERP\. Use the ERP format\./u);
  });

  it('says a 403 FIELD_WRITE_FORBIDDEN with the permission-changed sentence, and keeps the editor open', async () => {
    save.mockRejectedValue(refused(403, 'FIELD_WRITE_FORBIDDEN', [{ path: 'extensions.acme_erp.code', permission: 'erp:write', reason: 'missing-permission' }]));
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByRole('textbox', { name: 'ERP code' }), { target: { value: 'E-4' } });
    await userEvent.click(saveButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(core['declaredForm.error.permissionChanged']!));
    const input = screen.getByRole('textbox', { name: 'ERP code' });
    expect(input).toHaveValue('E-4');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(expect.stringContaining(core['declaredForm.error.permissionChanged']!));
  });

  it('keeps the draft through a 409, with the host’s sentence', async () => {
    save.mockRejectedValue(new Error('Someone else changed this record in the meantime.'));
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByRole('textbox', { name: 'ERP code' }), { target: { value: 'E-3' } });
    await userEvent.click(saveButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Someone else changed this record in the meantime.'));
    expect(screen.getByRole('textbox', { name: 'ERP code' })).toHaveValue('E-3');
  });

  it('a module switched off meanwhile (COMMAND_EXTENSION_UNCLAIMED): the notice in the field’s place and among the form’s notices', async () => {
    save.mockRejectedValue(refused(422, 'COMMAND_EXTENSION_UNCLAIMED', [{ path: 'extensions.acme_erp', issue: 'No module claims this key.' }]));
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByRole('textbox', { name: 'ERP code' }), { target: { value: 'E-5' } });
    await userEvent.click(saveButton());
    const sentence = core['saveSession.notice.moduleOff']!.replace('{label}', 'ERP code');
    const notices = screen.getByRole('region', { name: 'notices' });
    await waitFor(() => expect(within(notices).getByText(sentence)).toBeInTheDocument());
    const section = document.querySelector('[data-declared-section="identity"]') as HTMLElement;
    expect(within(section).getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'ERP code' })).toBeNull();
  });

  // --- T136 designer re-check -------------------------------------------------

  it('moves the focus to the module-off notice that replaces the field being saved', async () => {
    save.mockRejectedValue(refused(422, 'COMMAND_EXTENSION_UNCLAIMED', [{ path: 'extensions.acme_erp', issue: 'No module claims this key.' }]));
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByRole('textbox', { name: 'ERP code' }), { target: { value: 'E-5' } });
    await userEvent.click(saveButton());
    const sentence = core['saveSession.notice.moduleOff']!.replace('{label}', 'ERP code');
    const section = document.querySelector('[data-declared-section="identity"]') as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(within(section).getByText(sentence).closest('[tabindex="-1"]')));
    expect(document.activeElement).not.toBe(document.body);
  });

  it.each([
    ['a refusal', refused(422, 'FIELD_SLOT_INPUT_INVALID', [{ path: 'extensions.acme_erp.code', issue: 'Use the ERP format.' }])],
    ['a 409', new Error('Someone else changed this record in the meantime.')],
  ])('gives the focus back to the control after %s, never to the page', async (_name, failure) => {
    save.mockRejectedValue(failure);
    mount();
    await userEvent.click(await pencil());
    const input = await screen.findByRole('textbox', { name: 'ERP code' });
    fireEvent.change(input, { target: { value: 'bad' } });
    await userEvent.click(saveButton());
    await screen.findByText(/Use the ERP format\.|Someone else changed/u);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'ERP code' })));
  });

  it('mounts the error region empty with the editor, and names it only while there is a problem', async () => {
    mount();
    await userEvent.click(await pencil());
    const input = await screen.findByRole('textbox', { name: 'ERP code' });
    const region = screen.getByRole('alert');
    expect(region).toBeEmptyDOMElement();
    expect(input.getAttribute('aria-describedby') ?? '').not.toContain(region.id);
  });

  it('says a composite value as label: value pairs when the contribution brings no display', async () => {
    mount({ slots: [slot({ key: 'address', labelKey: 'slot.badge', type: 'composite' })], extensions: { acme_erp: { address: { city: 'Warszawa', zip: '00-001' } } } });
    await pencil('ERP badge');
    expect(screen.getByText('city: Warszawa, zip: 00-001')).toBeInTheDocument();
  });

  it('shows a slot as loading, with no Edit, while the host has not read its values yet', async () => {
    mount({ extensions: null });
    const busy = await waitFor(() => {
      const element = document.querySelector('[aria-busy="true"]');
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    expect(busy).toHaveTextContent('ERP code');
    // The state is said, not only shown.
    expect(within(busy).getByText(core['common.state.loading']!)).toHaveClass('sr-only');
    expect(screen.queryByRole('button', { name: edit('ERP code') })).toBeNull();
  });

  // --- T136 round 3 ------------------------------------------------------------

  it('says a slot whose values could not be read, with no loading state and no Edit — never "not set"', async () => {
    mount({ extensions: null, extensionsFailed: true });
    expect(await screen.findByText(core['common.inlineEdit.loadFailed']!)).toBeInTheDocument();
    expect(screen.getByText('ERP code')).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(screen.queryByText(core['common.inlineEdit.notSet']!)).toBeNull();
    expect(screen.queryByRole('button', { name: edit('ERP code') })).toBeNull();
  });

  it('holds the slot control read-only while its save is under way', async () => {
    let finish: () => void = () => undefined;
    save.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    mount();
    await userEvent.click(await pencil());
    const input = await screen.findByRole('textbox', { name: 'ERP code' });
    fireEvent.change(input, { target: { value: 'E-7' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'ERP code' })).toHaveAttribute('readonly'));
    finish();
    expect(await screen.findByText('E-7')).toBeInTheDocument();
  });

  it('warns in development that a composite slot should bring its own display', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mount({ slots: [slot({ key: 'address', labelKey: 'slot.badge', type: 'composite' })], extensions: { acme_erp: { address: { city: 'Warszawa' } } } });
      await pencil('ERP badge');
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/composite.*acme_erp\.address.*display/u));
    } finally {
      warn.mockRestore();
    }
  });

  it('without slotSave, renders the slot as an input of the host’s one request', async () => {
    mount({ inline: false });
    const input = await screen.findByRole('textbox', { name: 'ERP code' });
    expect(input).not.toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: edit('ERP code') })).toBeNull();
  });
});
