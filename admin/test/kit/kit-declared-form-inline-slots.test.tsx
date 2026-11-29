import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineAdminForm, defineFieldSet, type AdminFieldContribution, type FieldSlotProps } from '@endora-commerce/contracts';
import { ApiError, AuthProvider, EffectiveFormsProvider, ModulePresenceProvider } from '@endora-commerce/admin-kit/lib';
import {
  DeclaredFormProvider,
  DeclaredFormSection,
  useDeclaredForm,
  type DeclaredFormController,
} from '@endora-commerce/admin-kit/components';
import { AdminContributionsProvider } from '@endora-commerce/admin-kit/zones';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { adminSession, modulePresence } from '../helpers/render-with-session';

/**
 * `specs/193-admin-form-extensions/` T135 (D-300.59): `useDeclaredForm`'s
 * `slotSave: { mode: 'inline', save }`. A host that saves each fact on its own
 * renders each slot field the way it renders a fact — the kit's `InlineEdit`:
 * the slot component read-only in display mode, on a draft in the editor, the
 * host's callback on *Save*, a refusal as the inline error, and a draft kept
 * through a refusal and a `409`. Without `slotSave`, slots fold into the
 * host's one request (`kit-declared-form.test.tsx`).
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

const SLOT: AdminFieldContribution = {
  fieldSet: 'organization',
  key: 'code',
  type: 'string',
  weight: 0,
  labelKey: 'slot.code',
  helpKey: 'slot.codeHelp',
  anchor: { field: 'name', position: 'after' },
  component: () => Promise.resolve({ default: ErpCode }),
};

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const core = read('../packages/modules/_i18n/i18n/en.json');
const bundle = {
  core,
  _lifecycle: read('../packages/platform/src/lifecycle/i18n/en.json'),
  acme_erp: { 'slot.code': 'ERP code', 'slot.codeHelp': 'From the ERP.' },
};
const edit = (field: string): string => core['common.inlineEdit.edit']!.replace('{field}', field);

const save = vi.fn<(moduleId: string, key: string, value: unknown) => Promise<void>>();
let controller: DeclaredFormController | null = null;

function Host(props: { readonly inline: boolean }): ReactNode {
  const [extensions, setExtensions] = useState<Record<string, Record<string, unknown>>>({ acme_erp: { code: 'E-0' } });
  const declared = useDeclaredForm({
    form: FORM,
    fieldSet: FIELD_SET,
    recordId: 'org-1',
    values: { name: 'Acme' },
    initialValues: { name: 'Acme' },
    onChange: () => undefined,
    extensions,
    ...(props.inline
      ? {
          slotSave: {
            mode: 'inline' as const,
            save: async (moduleId: string, key: string, value: unknown): Promise<void> => {
              await save(moduleId, key, value);
              // The host reads the record again; the kit shows what it read.
              setExtensions({ [moduleId]: { [key]: value } });
            },
          },
        }
      : {}),
    render: { name: { label: 'Name', input: (p) => <Input {...p.control} value={String(p.value ?? '')} readOnly onChange={(): void => undefined} /> } },
  });
  controller = declared;
  return (
    <DeclaredFormProvider form={FORM} declared={declared}>
      <DeclaredFormSection section="identity" />
    </DeclaredFormProvider>
  );
}

function mount(inline = true): void {
  render(
    <TranslationProvider language="en" initialBundle={bundle}>
      <AuthProvider initial={adminSession({ permissions: ['*'] })}>
        <ModulePresenceProvider initial={modulePresence({ present: ['organizations', 'acme_erp'] })}>
          <AdminContributionsProvider entries={[{ moduleId: 'acme_erp', contributions: { fields: [SLOT] } }]}>
            <EffectiveFormsProvider initial={{ forms: [] }}>
              <Host inline={inline} />
            </EffectiveFormsProvider>
          </AdminContributionsProvider>
        </ModulePresenceProvider>
      </AuthProvider>
    </TranslationProvider>,
  );
}

const pencil = (): Promise<HTMLElement> => screen.findByRole('button', { name: edit('ERP code') });

beforeEach(() => {
  save.mockReset();
  save.mockResolvedValue(undefined);
  controller = null;
});

describe('slotSave inline — a slot field edited like a fact (T135)', () => {
  it('shows the stored value read-only in display mode, with Edit and the slot’s help tied to it', async () => {
    mount();
    const button = await pencil();
    expect(await screen.findByDisplayValue('E-0')).toHaveAttribute('readonly');
    expect(button).toHaveAccessibleDescription('From the ERP.');
    expect(controller?.inlineDraftsPending).toBe(false);
  });

  it('edits a draft in the slot component and saves it through the host’s callback alone', async () => {
    mount();
    await userEvent.click(await pencil());
    const input = await screen.findByLabelText('ERP code');
    expect(input).not.toHaveAttribute('readonly');
    expect(input).toHaveAccessibleDescription('From the ERP.');
    fireEvent.change(input, { target: { value: 'E-2' } });
    await waitFor(() => expect(controller?.inlineDraftsPending).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: core['common.action.save']! }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('acme_erp', 'code', 'E-2'));
    expect(await pencil()).toBeInTheDocument();
    expect(await screen.findByDisplayValue('E-2')).toHaveAttribute('readonly');
    expect(controller?.inlineDraftsPending).toBe(false);
  });

  it('drops the draft on Cancel and sends nothing', async () => {
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByLabelText('ERP code'), { target: { value: 'E-9' } });
    await userEvent.click(screen.getByRole('button', { name: core['common.action.cancel']! }));
    expect(await screen.findByDisplayValue('E-0')).toHaveAttribute('readonly');
    expect(save).not.toHaveBeenCalled();
    expect(controller?.inlineDraftsPending).toBe(false);
  });

  it('says a refusal of the slot value as the inline error, from the mapped details, and keeps the draft', async () => {
    save.mockRejectedValue(
      new ApiError(422, {
        error: {
          code: 'FIELD_SLOT_INPUT_INVALID',
          message: 'A field added by a module is not valid.',
          requestId: 'r',
          details: [{ path: 'extensions.acme_erp.code', issue: 'Use the ERP format.', message: 'Use the ERP format.' }],
        },
      } as never),
    );
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByLabelText('ERP code'), { target: { value: 'bad' } });
    await userEvent.click(screen.getByRole('button', { name: core['common.action.save']! }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Use the ERP format.');
    expect(screen.getByLabelText('ERP code')).toHaveValue('bad');
    expect(screen.getByLabelText('ERP code')).toHaveAttribute('aria-invalid', 'true');
  });

  it('keeps the draft through a 409, with the host’s sentence', async () => {
    save.mockRejectedValue(new Error('Someone else changed this record in the meantime.'));
    mount();
    await userEvent.click(await pencil());
    fireEvent.change(await screen.findByLabelText('ERP code'), { target: { value: 'E-3' } });
    await userEvent.click(screen.getByRole('button', { name: core['common.action.save']! }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed this record in the meantime.');
    expect(screen.getByLabelText('ERP code')).toHaveValue('E-3');
    expect(controller?.inlineDraftsPending).toBe(true);
  });

  it('without slotSave, renders the slot as an input of the host’s one request', async () => {
    mount(false);
    const input = await screen.findByRole('textbox', { name: 'ERP code' });
    expect(input).not.toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: edit('ERP code') })).toBeNull();
  });
});
