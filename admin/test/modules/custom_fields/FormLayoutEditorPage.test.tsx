import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { FormLayoutDetail, FormLayoutFieldInput, FormLayoutUndoResponse, FormLayoutWriteResponse } from '@endora-commerce/contracts';
import { expectNoAxeViolations } from '../../helpers/axe';
import { stubTranslationLanguages } from '../../helpers/translation-languages';
import { recordTabComponent } from '@endora-commerce/admin-kit/contributions';
import { BUNDLE, CORE_EN, detail, renderFormLayoutRoutes, row, slot, tr } from './form-layout-harness';

/**
 * `specs/193-admin-form-extensions/` WP-L2 — the operator form layout editor,
 * `/custom-fields/forms/:formId` (FR-091 – FR-096, US8,
 * `contracts/operator-form-layout.md` §2, §6).
 *
 * T067: the layers with their sources, the locks with their reasons, no *Hide*
 * on a required field, a text per enabled language and a Save refused without
 * the English one (issue #2599), a reset per layer, read-only without `custom_fields:forms`, and one
 * Save session. T119 (D-300.43): *Undo* after a save or a reset, and the
 * conflict report of a partial undo. T095 (D-300.17): a slot row's
 * `orphaned`, which only the screen can see.
 */

const client = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), set: vi.fn(), reset: vi.fn(), undo: vi.fn() }));

vi.mock('../../../../packages/modules/custom_fields/src/admin/api/form-layout-client', () => ({
  formLayoutClient: {
    list: (...args: unknown[]) => client.list(...args),
    get: (...args: unknown[]) => client.get(...args),
    set: (...args: unknown[]) => client.set(...args),
    reset: (...args: unknown[]) => client.reset(...args),
    undo: (...args: unknown[]) => client.undo(...args),
  },
}));

const { FormLayoutPage } = await import('../../../../packages/modules/custom_fields/src/admin/pages/FormLayoutPage');
const { FormLayoutEditorPage } = await import('../../../../packages/modules/custom_fields/src/admin/pages/FormLayoutEditorPage');
const SCREENS = { FormLayoutPage, FormLayoutEditorPage };

let current: FormLayoutDetail;

const written = (operationId: string | null): FormLayoutWriteResponse => ({ formId: 'organization.edit', operationId, rows: [] });

beforeEach(() => {
  current = detail();
  for (const fn of Object.values(client)) fn.mockReset();
  client.get.mockImplementation(async () => current);
  stubTranslationLanguages();
  client.set.mockResolvedValue(written('00000000-0000-4000-8000-0000000000a1'));
  client.reset.mockResolvedValue(written('00000000-0000-4000-8000-0000000000b2'));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The row of one field (or slot) in the editor, named by its key. */
const fieldRow = (key: string): HTMLElement => screen.getByRole('group', { name: key });

async function open(options: Parameters<typeof renderFormLayoutRoutes>[1] = {}): Promise<void> {
  renderFormLayoutRoutes(SCREENS, options);
  await screen.findByRole('heading', { level: 1, name: 'Organization: edit' });
  await screen.findByRole('group', { name: 'taxId' });
}

function adjust(key: string): HTMLElement {
  fireEvent.click(within(fieldRow(key)).getByRole('button', { name: tr('formLayout.field.adjustNamed', { field: key }) }));
  return fieldRow(key);
}

const saveButton = (count: number): HTMLElement =>
  screen.getByRole('button', { name: CORE_EN[`saveSession.action.count.${count === 1 ? 'one' : 'other'}`]!.replace('{count}', String(count)) });

describe('the operator form layout editor (T067)', () => {
  it('shows each field’s layers with their sources: core, the deployment module, and the operator', async () => {
    await open();
    const taxId = fieldRow('taxId');
    expect(within(taxId).getByText(tr('formLayout.layer.core', { section: 'Identity' }))).toBeInTheDocument();
    expect(within(taxId).getByText(tr('formLayout.layer.code', { origin: 'Deployment', module: 'acme_overlay', kinds: 'label' }))).toBeInTheDocument();
    expect(within(taxId).getByText(tr('formLayout.layer.operator', { kinds: 'label' }))).toBeInTheDocument();
    expect(within(fieldRow('name')).getByText(tr('formLayout.layer.coreRequired', { section: 'Identity' }))).toBeInTheDocument();
    expect(within(fieldRow('name')).getByText(tr('formLayout.layer.operatorNone'))).toBeInTheDocument();
    expect(fieldRow('name')).toHaveAccessibleName('name');
    expect(within(fieldRow('name')).getByText('Name')).toBeInTheDocument();
    expect(within(fieldRow('taxId')).getByText('Tax ID')).toBeInTheDocument();

    // The deployment's value is the current default, with the module that set it.
    adjust('taxId');
    expect(within(fieldRow('taxId')).getByText(tr('formLayout.input.codeValue', { module: 'acme_overlay', text: 'NIP' }))).toBeInTheDocument();
    expect(within(fieldRow('taxId')).getByRole('textbox', { name: 'Label (English)' })).toHaveValue('VAT number');
  });

  it('titles sections and position choices with the host label, and keeps the option value as the key', async () => {
    await open();
    expect(screen.getByRole('heading', { name: 'Identity' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: tr('formLayout.editor.section', { section: 'extra' }) })).toBeInTheDocument();
    const position = within(adjust('name')).getByRole('combobox', { name: tr('formLayout.input.position') });
    expect(within(position).getByRole('option', { name: tr('formLayout.position.section', { section: 'Identity' }) })).toHaveAttribute('value', 'section:identity');
    expect(within(position).getByRole('option', { name: tr('formLayout.position.section', { section: 'extra' }) })).toHaveAttribute('value', 'section:extra');
    expect(within(position).getByRole('option', { name: tr('formLayout.position.before', { field: 'Tax ID' }) })).toHaveAttribute('value', 'before:taxId');
    expect(within(position).getByRole('option', { name: tr('formLayout.position.after', { field: 'phone' }) })).toHaveAttribute('value', 'after:phone');
    expect(fieldRow('name')).toHaveAccessibleName('name');
    expect(fieldRow('phone')).toHaveAccessibleName('phone');
  });

  it('shows each lock with its reason, and a deployment’s read-only that cannot be cleared', async () => {
    await open();
    const phone = adjust('phone');
    const readOnly = within(phone).getByRole('switch', { name: tr('formLayout.input.readOnly') });
    expect(readOnly).toHaveAttribute('aria-checked', 'true');
    expect(readOnly).toHaveAttribute('aria-disabled', 'true');
    expect(readOnly).toHaveAccessibleDescription(tr('formLayout.lock.codeReadOnly', { module: 'acme_overlay' }));
    const name = adjust('name');
    expect(within(name).getByText(tr('formLayout.lock.notAccepted', { kinds: 'placeholder' }))).toBeInTheDocument();
  });

  it('offers no Hide control on a required field, and says why', async () => {
    await open();
    const name = adjust('name');
    expect(within(name).queryByRole('switch', { name: tr('formLayout.input.hidden') })).toBeNull();
    expect(within(name).getByText(tr('formLayout.lock.required'))).toBeInTheDocument();
    // An optional field has one.
    expect(within(adjust('parentId')).getByRole('switch', { name: tr('formLayout.input.hidden') })).toBeInTheDocument();
  });

  it('refuses a Save without the English text before any request, and needs no other language (issue #2599)', async () => {
    await open();
    const name = adjust('name');
    fireEvent.change(within(name).getByRole('textbox', { name: 'Label (Polish)' }), { target: { value: 'Nazwa firmy' } });
    fireEvent.click(saveButton(1));
    expect(await screen.findByText(CORE_EN['saveSession.summary.refused']!)).toBeInTheDocument();
    const english = within(fieldRow('name')).getByRole('textbox', { name: 'Label (English)' });
    expect(english).toHaveAttribute('aria-invalid', 'true');
    expect(english).toHaveAccessibleDescription(tr('formLayout.error.language-missing'));
    expect(client.set).not.toHaveBeenCalled();

    fireEvent.change(english, { target: { value: 'Company name' } });
    fireEvent.change(within(fieldRow('name')).getByRole('textbox', { name: 'Label (Polish)' }), { target: { value: '' } });
    fireEvent.click(saveButton(1));
    await waitFor(() => expect(client.set).toHaveBeenCalledTimes(1));
    expect(client.set).toHaveBeenCalledWith('organization.edit', [{ key: 'name', version: 0, labels: { en: 'Company name' } }]);
  });

  it('offers every enabled language, and keeps the text of one switched off since (issue #2599)', async () => {
    stubTranslationLanguages(['en', 'pl', 'de']);
    const read = detail();
    current = {
      ...read,
      fields: read.fields.map((field) =>
        field.key === 'taxId' ? { ...field, operator: row('taxId', { version: 7, labels: { en: 'VAT number', pl: 'NIP', fr: 'Numéro de TVA' } }) } : field,
      ),
    };
    await open();
    const taxId = adjust('taxId');
    const label = within(taxId).getByRole('group', { name: 'Label' });
    const languages = (): string[] => Array.from(label.querySelectorAll('input')).map((input) => input.lang);
    // English is required and stays in view; the others fold (issue #3775).
    expect(languages()).toEqual(['en']);
    fireEvent.click(within(label).getByRole('button', { name: 'Translations: 3 of 4 filled in, Label of Tax ID' }));
    expect(languages()).toEqual(['en', 'pl', 'de', 'fr']);
    fireEvent.change(within(label).getByRole('textbox', { name: 'Label (German)' }), { target: { value: 'USt-IdNr.' } });
    fireEvent.click(saveButton(1));
    await waitFor(() => expect(client.set).toHaveBeenCalledTimes(1));
    expect(client.set.mock.calls[0]![1][0].labels).toEqual({ en: 'VAT number', pl: 'NIP', fr: 'Numéro de TVA', de: 'USt-IdNr.' });
  });

  it('opens a folded text that is refused, says it at the language that is too long, and focuses it (issue #3775)', async () => {
    stubTranslationLanguages(['en', 'pl', 'de']);
    await open();
    const label = within(adjust('name')).getByRole('group', { name: 'Label' });
    const toggle = (): HTMLElement => within(label).getByRole('button', { name: /^Translations: / });
    fireEvent.change(within(label).getByRole('textbox', { name: 'Label (English)' }), { target: { value: 'Company' } });
    fireEvent.click(toggle());
    fireEvent.change(within(label).getByRole('textbox', { name: 'Label (German)' }), { target: { value: 'x'.repeat(201) } });
    fireEvent.click(toggle());
    expect(within(label).queryByRole('textbox', { name: 'Label (German)' })).toBeNull();
    fireEvent.click(saveButton(1));
    const german = await within(label).findByRole('textbox', { name: 'Label (German)' });
    expect(german).toHaveAccessibleDescription(tr('formLayout.error.too-long', { limit: 200 }));
    expect(within(label).getByRole('textbox', { name: 'Label (English)' })).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: /^Show\s*Form layout$/ }));
    await waitFor(() => expect(german).toHaveFocus());
    // Correcting it clears the refusal and does not fold the field away.
    fireEvent.change(german, { target: { value: 'Firma' } });
    expect(german).toBeInTheDocument();
    expect(client.set).not.toHaveBeenCalled();
  });

  it('resets a kind to the deployment’s value where a module sets one, and to core where none does', async () => {
    await open();
    const taxId = adjust('taxId');
    expect(within(taxId).queryByRole('button', { name: new RegExp(`^${tr('formLayout.reset.toCore')}`, 'u') })).toBeNull();
    fireEvent.click(within(taxId).getByRole('button', { name: `${tr('formLayout.reset.toDeployment')} (label)` }));
    expect(within(fieldRow('taxId')).getByRole('textbox', { name: 'Label (English)' })).toHaveValue('');

    const parent = adjust('parentId');
    fireEvent.click(within(parent).getByRole('button', { name: `${tr('formLayout.reset.toCore')} (label)` }));
    fireEvent.click(saveButton(2));
    await waitFor(() => expect(client.set).toHaveBeenCalledTimes(1));
    // A row left with nothing set is sent with nothing, which deletes it.
    expect(client.set).toHaveBeenCalledWith('organization.edit', [
      { key: 'taxId', version: 7 },
      { key: 'parentId', version: 7 },
    ]);
  });

  it('is read-only without custom_fields:forms: no Save, no reset, no reorder, every control inert', async () => {
    await open({ permissions: ['custom_fields:read'] });
    expect(screen.getByText(tr('formLayout.editor.readOnly'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Save/u })).toBeNull();
    expect(screen.queryByRole('button', { name: tr('formLayout.editor.resetForm') })).toBeNull();
    expect(screen.queryByRole('button', { name: CORE_EN['reorder.moveRowUp']!.replace('{name}', 'taxId') })).toBeNull();
    expect(screen.queryByRole('button', { name: tr('formLayout.remove.named', { field: 'legacyCode' }) })).toBeNull();
    const taxId = adjust('taxId');
    expect(within(taxId).getByRole('textbox', { name: 'Label (English)' })).toBeDisabled();
    expect(within(taxId).queryByRole('button', { name: new RegExp(tr('formLayout.reset.toDeployment'), 'u') })).toBeNull();
  });

  it('runs every change through one Save: one request with each changed key, then reads the form again', async () => {
    await open();
    fireEvent.change(within(adjust('name')).getByRole('textbox', { name: 'Label (English)' }), { target: { value: 'Company' } });
    fireEvent.change(within(fieldRow('name')).getByRole('textbox', { name: 'Label (Polish)' }), { target: { value: 'Firma' } });
    fireEvent.click(within(adjust('parentId')).getByRole('switch', { name: tr('formLayout.input.hidden') }));
    fireEvent.click(within(fieldRow('taxId')).getByRole('button', { name: CORE_EN['reorder.moveRowUp']!.replace('{name}', 'taxId') }));
    expect(saveButton(3)).toBeInTheDocument();

    const reads = client.get.mock.calls.length;
    fireEvent.click(saveButton(3));
    await waitFor(() => expect(client.set).toHaveBeenCalledTimes(1));
    const [, fields] = client.set.mock.calls[0] as [string, FormLayoutFieldInput[]];
    expect(fields).toEqual([
      { key: 'name', version: 0, labels: { en: 'Company', pl: 'Firma' } },
      { key: 'taxId', version: 7, labels: { en: 'VAT number', pl: 'Numer VAT' }, position: { before: 'name' } },
      { key: 'parentId', version: 7, labels: { en: 'Parent', pl: 'Nadrzędna' }, hidden: true },
    ]);
    await waitFor(() => expect(client.get.mock.calls.length).toBeGreaterThan(reads));
    // The Save is spent: nothing is left to save.
    expect(await screen.findByText(CORE_EN['saveSession.action.noChanges']!)).toBeInTheDocument();
  });

  it('puts the server’s refusal on the field and kind it names', async () => {
    await open();
    client.set.mockRejectedValueOnce(
      new ApiError(422, {
        error: {
          code: 'FORM_LAYOUT_OVERRIDE_INVALID' as never,
          message: 'Some of the form layout changes cannot be applied.',
          // `{ path, code }[]` (`FormLayoutOverrideInvalidDetailSchema`), not the envelope's Zod-shaped default.
          details: [{ path: 'fields.0.hidden', code: 'required-not-fillable' }] as never,
        },
      }),
    );
    fireEvent.click(within(adjust('parentId')).getByRole('switch', { name: tr('formLayout.input.hidden') }));
    fireEvent.click(saveButton(1));
    expect(await within(fieldRow('parentId')).findByText(tr('formLayout.error.required-not-fillable'))).toBeInTheDocument();
    expect(screen.getByText(CORE_EN['saveSession.summary.failed']!)).toBeInTheDocument();
  });

  it('lists a row the form no longer applies with its reason, and removes it at once', async () => {
    await open();
    const legacy = fieldRow('legacyCode');
    expect(within(legacy).getByText(tr('formLayout.status.orphaned'))).toBeInTheDocument();
    expect(within(legacy).getByText(tr('formLayout.status.explain.orphaned'))).toBeInTheDocument();
    fireEvent.click(within(legacy).getByRole('button', { name: tr('formLayout.remove.named', { field: 'legacyCode' }) }));
    const dialog = await screen.findByRole('dialog', { name: tr('formLayout.remove.title') });
    fireEvent.click(within(dialog).getByRole('button', { name: tr('formLayout.remove') }));
    await waitFor(() => expect(client.reset).toHaveBeenCalledWith('organization.edit', ['legacyCode']));
  });
});

describe('undo (T119, D-300.43)', () => {
  it('offers Undo for the operation a save wrote, and undoes it', async () => {
    client.undo.mockResolvedValue({ operationId: '00000000-0000-4000-8000-0000000000a1', undoStatus: 'reverted', reverted: ['row-name'], conflicts: [] } satisfies FormLayoutUndoResponse);
    await open();
    fireEvent.click(within(adjust('parentId')).getByRole('switch', { name: tr('formLayout.input.hidden') }));
    fireEvent.click(saveButton(1));
    expect(await screen.findByText(tr('formLayout.undo.saved'))).toBeInTheDocument();
    const reads = client.get.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: tr('formLayout.undo.action') }));
    await waitFor(() => expect(client.undo).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000a1'));
    expect(await screen.findByText(tr('formLayout.undo.done'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: tr('formLayout.undo.action') })).toBeNull();
    await waitFor(() => expect(client.get.mock.calls.length).toBeGreaterThan(reads));
  });

  it('offers Undo after a reset too', async () => {
    client.undo.mockResolvedValue({ operationId: '00000000-0000-4000-8000-0000000000b2', undoStatus: 'reverted', reverted: ['row-legacyCode'], conflicts: [] } satisfies FormLayoutUndoResponse);
    await open();
    fireEvent.click(screen.getByRole('button', { name: tr('formLayout.editor.resetForm') }));
    const dialog = await screen.findByRole('dialog', { name: tr('formLayout.editor.resetForm.title') });
    fireEvent.click(within(dialog).getByRole('button', { name: tr('formLayout.editor.resetForm') }));
    await waitFor(() => expect(client.reset).toHaveBeenCalledWith('organization.edit', undefined));
    expect(await screen.findByText(tr('formLayout.undo.removed'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: tr('formLayout.undo.action') }));
    await waitFor(() => expect(client.undo).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000b2'));
  });

  it('reports the rows a partial undo left alone, with their reasons, and offers to try again', async () => {
    client.undo.mockResolvedValueOnce({
      operationId: '00000000-0000-4000-8000-0000000000a1',
      undoStatus: 'partially_reverted',
      reverted: ['row-parentId'],
      conflicts: [
        { recordId: 'row-name', fieldKey: 'name', reason: 'changed_since_operation' },
        { recordId: 'row-phone', fieldKey: 'phone', reason: 'no-longer-valid' },
      ],
    } satisfies FormLayoutUndoResponse);
    await open();
    fireEvent.click(within(adjust('parentId')).getByRole('switch', { name: tr('formLayout.input.hidden') }));
    fireEvent.click(saveButton(1));
    await screen.findByText(tr('formLayout.undo.saved'));
    fireEvent.click(screen.getByRole('button', { name: tr('formLayout.undo.action') }));
    const report = (await screen.findByText(tr('formLayout.undo.partial'))).closest('[role="alert"], [role="status"], div') as HTMLElement;
    expect(within(report).getByText(tr('formLayout.undo.conflict', { field: 'name', reason: tr('formLayout.undo.reason.changed_since_operation') }))).toBeInTheDocument();
    expect(within(report).getByText(tr('formLayout.undo.conflict', { field: 'phone', reason: tr('formLayout.undo.reason.no-longer-valid') }))).toBeInTheDocument();
    client.undo.mockResolvedValueOnce({ operationId: '00000000-0000-4000-8000-0000000000a1', undoStatus: 'reverted', reverted: ['row-name'], conflicts: [] });
    fireEvent.click(screen.getByRole('button', { name: tr('formLayout.undo.retry') }));
    await waitFor(() => expect(client.undo).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(tr('formLayout.undo.done'))).toBeInTheDocument();
  });
});

describe('slot rows (T095, D-300.17)', () => {
  it('lists an active slot row that no present, permitted contribution declares as orphaned, and keeps it removable', async () => {
    current = detail({
      slots: [
        { key: 'acme_erp.code', operator: row('acme_erp.code', { hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'active', notices: [] },
        { key: 'acme_erp.secret', operator: row('acme_erp.secret', { hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'active', notices: [] },
        { key: 'acme_erp.gone', operator: row('acme_erp.gone', { hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'active', notices: [] },
        { key: 'acme_off.flag', operator: row('acme_off.flag', { hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'owner-absent', notices: [] },
      ],
    });
    await open();
    // Contributed by a present module the reader may see: in use, editable.
    expect(within(fieldRow('acme_erp.code')).queryByText(tr('formLayout.status.orphaned'))).toBeNull();
    expect(within(fieldRow('acme_erp.code')).getByText('ERP code')).toBeInTheDocument();
    // Its contribution is gated on a permission the reader lacks, and one no contribution declares: orphaned.
    expect(within(fieldRow('acme_erp.secret')).getByText(tr('formLayout.status.orphaned'))).toBeInTheDocument();
    expect(within(fieldRow('acme_erp.gone')).getByText(tr('formLayout.status.orphaned'))).toBeInTheDocument();
    // The server's own status stands where it is not `active`.
    expect(within(fieldRow('acme_off.flag')).getByText(tr('formLayout.status.owner-absent'))).toBeInTheDocument();
    expect(within(fieldRow('acme_erp.gone')).getByRole('button', { name: tr('formLayout.remove.named', { field: 'acme_erp.gone' }) })).toBeInTheDocument();
  });

  it('offers a contributed slot with no row yet, with the slot kinds only', async () => {
    await open();
    const code = adjust('acme_erp.code');
    expect(within(code).getByRole('textbox', { name: 'Label (English)' })).toBeInTheDocument();
    expect(within(code).getByRole('switch', { name: tr('formLayout.input.hidden') })).toBeInTheDocument();
    expect(within(code).queryByRole('textbox', { name: 'Placeholder (English)' })).toBeNull();
    expect(within(code).queryByRole('switch', { name: tr('formLayout.input.readOnly') })).toBeNull();
    fireEvent.click(within(code).getByRole('switch', { name: tr('formLayout.input.hidden') }));
    fireEvent.click(saveButton(1));
    await waitFor(() => expect(client.set).toHaveBeenCalledWith('organization.edit', [{ key: 'acme_erp.code', version: 0, hidden: true }]));
  });
});

describe('the live preview (operator-form-layout.md §6)', () => {
  const preview = (): HTMLElement => screen.getByRole('region', { name: tr('formLayout.editor.preview.title') });
  const previewLabels = (): string[] =>
    within(preview())
      .getAllByRole('textbox')
      .map((input) => input.getAttribute('aria-label') ?? (document.querySelector(`label[for="${input.id}"]`)?.textContent ?? '').replace(/\s*\*$/u, '').trim());

  it('lays out the unsaved layout: operator labels, code labels, hidden fields and slots in place', async () => {
    await open();
    // Host label for name; operator labels for taxId and parentId (they beat the host label);
    // the key where there is neither (phone). acme_erp's slot sits after taxId.
    expect(previewLabels()).toEqual(['Name', 'VAT number', 'ERP code', 'phone', 'Parent']);
    expect(within(preview()).getByRole('group', { name: 'Identity' })).toBeInTheDocument();
    expect(within(preview()).getByRole('group', { name: tr('formLayout.editor.section', { section: 'extra' }) })).toBeInTheDocument();
    fireEvent.click(within(adjust('parentId')).getByRole('switch', { name: tr('formLayout.input.hidden') }));
    fireEvent.click(within(adjust('taxId')).getByRole('button', { name: `${tr('formLayout.reset.toDeployment')} (label)` }));
    fireEvent.click(within(fieldRow('taxId')).getByRole('button', { name: CORE_EN['reorder.moveRowUp']!.replace('{name}', 'taxId') }));
    expect(previewLabels()).toEqual(['NIP', 'ERP code', 'Name', 'phone']);
    for (const input of within(preview()).getAllByRole('textbox')) expect(input).toHaveAttribute('readonly');
  });

  it('mounts no declared form: the preview is not a host render (check:admin-forms)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const source = readFileSync(resolve(process.cwd(), '../packages/modules/custom_fields/src/admin/components/FormLayoutPreview.tsx'), 'utf8');
    expect(source).not.toMatch(/<DeclaredForm(?:Provider|Section)\b|\buseDeclaredForm\(|import[^;]*DeclaredForm/u);
  });
});

describe('the screen’s states', () => {
  it('says a form nobody declares, with the way back', async () => {
    client.get.mockRejectedValueOnce(new ApiError(404, { error: { code: 'NOT_FOUND' as never, message: 'No such form.' } }));
    renderFormLayoutRoutes(SCREENS, { initialEntries: ['/custom-fields/forms/widget.edit'] });
    expect(await screen.findByText(tr('formLayout.editor.notFound'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: tr('formLayout.title') })).toHaveAttribute('href', '/custom-fields/forms');
  });

  it('says a failed read and offers Retry', async () => {
    client.get.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL' as never, message: 'The server is down.' } }));
    renderFormLayoutRoutes(SCREENS);
    expect(await screen.findByText('The server is down.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: CORE_EN['common.action.retry']! }));
    expect(await screen.findByRole('group', { name: 'taxId' })).toBeInTheDocument();
  });

  it('states that hiding and read-only do not restrict the API', async () => {
    await open();
    expect(screen.getByText(tr('formLayout.editor.presentationOnly'))).toBeInTheDocument();
  });

  it('has no axe violations, with a field open (T068)', async () => {
    await open();
    adjust('taxId');
    adjust('name');
    await expectNoAxeViolations(document.body);
  });
});

describe('slots on a contributed record tab (spec 197 WP-14, T102)', () => {
  /** `acme_erp` adds a tab to the organization detail and anchors `policy` to it; `code` stays after the tax ID. */
  const TABBED = [
    {
      moduleId: 'acme_erp',
      contributions: {
        zones: [
          recordTabComponent('organization.detail.tabs', () => Promise.resolve({ default: (): null => null }), {
            tab: { id: 'acme_erp.credit', labelKey: 'tab.credit' },
            weight: 0,
          }),
        ],
        fields: [slot('code', 'slot.code'), slot('policy', 'slot.policy', { forms: ['organization.edit'], anchor: { tab: 'acme_erp.credit', position: 'start' } })],
      },
    },
  ];
  const TABBED_BUNDLE = { ...BUNDLE, acme_erp: { ...BUNDLE['acme_erp'], 'tab.credit': 'Credit insurance', 'slot.policy': 'Policy number' } };
  const onTab = (): HTMLElement => screen.getByRole('region', { name: tr('formLayout.editor.slots.onTab', { tab: 'Credit insurance' }) });

  it('lists a tab-anchored slot under its tab’s label, apart from the form’s other slots', async () => {
    await open({ contributions: TABBED, bundle: TABBED_BUNDLE });
    expect(within(onTab()).getByRole('group', { name: 'acme_erp.policy' })).toBeInTheDocument();
    expect(within(onTab()).getByText('Policy number')).toBeInTheDocument();
    expect(within(onTab()).queryByRole('group', { name: 'acme_erp.code' })).toBeNull();
    expect(fieldRow('acme_erp.code')).toBeInTheDocument();
  });

  it('offers its label, help and Hide, and no position: its place is its tab (193 FR-128)', async () => {
    await open({ contributions: TABBED, bundle: TABBED_BUNDLE });
    const policy = adjust('acme_erp.policy');
    expect(within(policy).getByRole('textbox', { name: 'Label (English)' })).toBeInTheDocument();
    expect(within(policy).getByRole('switch', { name: tr('formLayout.input.hidden') })).toBeInTheDocument();
    expect(within(policy).queryByRole('combobox', { name: tr('formLayout.input.position') })).toBeNull();
    // A slot in the form's sections still offers one.
    expect(within(adjust('acme_erp.code')).getByRole('combobox', { name: tr('formLayout.input.position') })).toBeInTheDocument();
  });

  it('previews the slot under its tab’s label, not in a section', async () => {
    await open({ contributions: TABBED, bundle: TABBED_BUNDLE });
    const preview = screen.getByRole('region', { name: tr('formLayout.editor.preview.title') });
    const group = within(preview).getByRole('group', { name: tr('formLayout.editor.slots.onTab', { tab: 'Credit insurance' }) });
    expect(within(group).getByRole('textbox', { name: 'Policy number' })).toBeInTheDocument();
    for (const section of within(preview).getAllByRole('group').filter((candidate) => candidate !== group)) {
      expect(within(section).queryByRole('textbox', { name: 'Policy number' })).toBeNull();
    }
  });
});
