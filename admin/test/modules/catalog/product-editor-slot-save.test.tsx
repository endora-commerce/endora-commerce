import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { ContributedTabFields } from '@endora-commerce/admin-kit/components';
import { recordTabComponent } from '@endora-commerce/admin-kit/contributions';
import {
  PRODUCT_FORMS,
  type AdminFieldContribution,
  type FieldSlotProps,
  type ScopeRef,
} from '@endora-commerce/contracts';
import { BASE, CH_RETAIL, PRODUCT_ID, VALID_SCOPES, api, en, renderEditor, scopedField, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';
import { shippedCoreBundle } from '../../helpers/core-bundle';

/**
 * `specs/193-admin-form-extensions/` WP-P2 (FR-013, FR-015, FR-016, FR-127; owner ruling A on
 * #2083) — a module's slot field in the product editor's *Content* section is saved by the
 * editor's one Save: the host part sends the changed slot values as `extensions` on
 * `PATCH …/products/:id`, which runs `product.update`, under the version read, and sends its
 * scoped write next under the version that answer moved to. The editor reads the slot values
 * with `?extensions=` for exactly the modules it renders, shows what was saved, keeps a staged
 * value across a tab switch, says a refused value at its field, and never offers an editable slot
 * whose read failed, or below Global (slot values are the product's, at Global).
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const core = shippedCoreBundle('en').core as Record<string, string>;
const SLOT_MODULE = 'acme_pim';
const SLOT_READ = `${BASE}?extensions=${SLOT_MODULE}`;

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return (
    <input
      {...props.control}
      data-testid="slot-erp-name"
      value={props.value ?? ''}
      readOnly={props.readOnly}
      onChange={(event): void => props.onChange(event.target.value)}
    />
  );
}

const SLOT: AdminFieldContribution = {
  fieldSet: 'product',
  forms: [PRODUCT_FORMS.edit.id],
  key: 'erpName',
  type: 'string',
  anchor: { field: 'name', position: 'after' },
  weight: 0,
  labelKey: 'slot.erpName',
  component: () => Promise.resolve({ default: SlotInput }),
};
const REGISTRY = [{ moduleId: SLOT_MODULE, contributions: { fields: [SLOT] } }];

function read(scope: ScopeRef) {
  return scopedValuesResponse({
    scope,
    version: '7',
    validScopes: VALID_SCOPES,
    fields: {
      name: scopedField('Drill', { source: 'set', ownValue: 'Drill', required: true }),
      description: scopedField('Text', { source: 'set', ownValue: 'Text' }),
    },
  });
}

/** The editor wired with the slot module, whose read answers `slotRead`. */
function open(options: { url?: string; slotRead?: () => unknown } = {}): void {
  const slotRead = options.slotRead ?? ((): unknown => ({ data: { id: PRODUCT_ID, extensions: { [SLOT_MODULE]: { erpName: 'DR-1' } } } }));
  setUpEditorApi({ read, extra: (path) => (path === SLOT_READ ? slotRead() : undefined) });
  api.put.mockImplementation(async (path: string) => (path.endsWith('/scoped-values') ? { ...read({ level: 'global' }), warnings: [] } : { data: null }));
  renderEditor(ProductEditor, {
    url: options.url ?? `/catalog/products/${PRODUCT_ID}?scope=global&tab=details`,
    contributions: REGISTRY as never,
    present: [SLOT_MODULE],
  });
}

function apiError(status: number, code: string, details?: unknown): ApiError {
  return new ApiError(status, { error: { code, message: code, ...(details ? { details } : {}) } } as never);
}

const patches = (): unknown[][] => api.patch.mock.calls.filter(([path]) => String(path).startsWith(BASE));
const scopedPuts = (): unknown[][] => api.put.mock.calls.filter(([path]) => path === `${BASE}/scoped-values`);

async function loadedSlot(): Promise<HTMLElement> {
  const slot = await screen.findByTestId('slot-erp-name');
  await waitFor(() => expect(slot).toHaveValue('DR-1'));
  await waitFor(() => expect(slot).not.toHaveAttribute('readonly'));
  return slot;
}

afterEach(() => cleanup());

describe('a product slot field saves with the editor’s one Save (193 WP-P2, FR-127)', () => {
  it('reads the slot values with ?extensions= for exactly the rendered modules', async () => {
    open();
    await loadedSlot();
    const reads = api.get.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(`${BASE}?`));
    expect(new Set(reads)).toEqual(new Set([SLOT_READ]));
  });

  it('counts a slot edit, sends it as extensions on the product PATCH, and shows the value saved', async () => {
    open();
    api.patch.mockResolvedValue({ data: { id: PRODUCT_ID, extensions: { [SLOT_MODULE]: { erpName: 'DR-2' } } }, warnings: [], version: '8' });
    const slot = await loadedSlot();
    fireEvent.change(slot, { target: { value: 'DR-2' } });
    const save = await screen.findByRole('button', { name: /^Save 1 change/ });
    fireEvent.click(save);

    await waitFor(() => expect(patches()).toHaveLength(1));
    const [path, body] = patches()[0]!;
    expect(path).toBe(SLOT_READ);
    expect(body).toEqual({ version: '7', extensions: { [SLOT_MODULE]: { erpName: 'DR-2' } } });
    // No scoped change was staged: the PATCH is the whole Save.
    expect(scopedPuts()).toHaveLength(0);
    await waitFor(() => expect(screen.getByTestId('slot-erp-name')).toHaveValue('DR-2'));
    expect(await screen.findByRole('button', { name: new RegExp(`^${en['productEditor.save.action']}`) })).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the saved value when the answer carries none, and sends the next scoped write under the moved version', async () => {
    open();
    api.patch.mockResolvedValue({ data: { id: PRODUCT_ID }, warnings: [], version: '8' });
    const slot = await loadedSlot();
    fireEvent.change(slot, { target: { value: 'DR-3' } });
    fireEvent.change(screen.getByLabelText(en['productEditor.field.name']!), { target: { value: 'Wiertarka' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Save 2 change/ }));

    await waitFor(() => expect(scopedPuts()).toHaveLength(1));
    expect(patches()).toHaveLength(1);
    // The slot write first, then the scoped one under the version it moved to.
    expect(api.patch.mock.invocationCallOrder[0]!).toBeLessThan(api.put.mock.invocationCallOrder.at(-1)!);
    expect(scopedPuts()[0]![1]).toMatchObject({ version: '8', changes: { name: 'Wiertarka' } });
    expect((patches()[0]![1] as { extensions: unknown }).extensions).toEqual({ [SLOT_MODULE]: { erpName: 'DR-3' } });
    await waitFor(() => expect(screen.getByTestId('slot-erp-name')).toHaveValue('DR-3'));
  });

  it('keeps a staged slot value across a tab switch', async () => {
    open();
    const slot = await loadedSlot();
    fireEvent.change(slot, { target: { value: 'DR-4' } });
    fireEvent.click(screen.getByRole('tab', { name: en['productEditor.tab.media']! }));
    fireEvent.click(await screen.findByRole('tab', { name: en['productEditor.tab.details']! }));
    expect(await screen.findByTestId('slot-erp-name')).toHaveValue('DR-4');
    expect(screen.getByRole('button', { name: /^Save 1 change/ })).toBeInTheDocument();
  });

  it('shows a refused slot value at its field, and writes no scoped change after it', async () => {
    open();
    api.patch.mockRejectedValue(
      apiError(422, 'FIELD_SLOT_INPUT_INVALID', [{ path: `extensions.${SLOT_MODULE}.erpName`, message: 'An ERP name is at most 8 characters.' }]),
    );
    const slot = await loadedSlot();
    fireEvent.change(slot, { target: { value: 'FAR-TOO-LONG' } });
    fireEvent.change(screen.getByLabelText(en['productEditor.field.name']!), { target: { value: 'Wiertarka' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Save 2 change/ }));

    expect(await screen.findByText('An ERP name is at most 8 characters.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('slot-erp-name')).toHaveAttribute('aria-invalid', 'true'));
    expect(scopedPuts()).toHaveLength(0);
    // Both changes stay staged for the next Save.
    expect(screen.getByTestId('slot-erp-name')).toHaveValue('FAR-TOO-LONG');
    expect(screen.getByRole('button', { name: /^Save 2 change/ })).toBeInTheDocument();
  });

  it('a failed read leaves the slot read-only and offers to read again', async () => {
    let fail = true;
    open({ slotRead: () => (fail ? Promise.reject(apiError(500, 'INTERNAL')) : { data: { id: PRODUCT_ID, extensions: { [SLOT_MODULE]: { erpName: 'DR-1' } } } }) });
    const alert = await screen.findByTestId('product-slot-read-error');
    expect(alert).toHaveTextContent(en['productEditor.slots.readFailed']!);
    expect(screen.getByTestId('slot-erp-name')).toHaveAttribute('readonly');
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: en['productEditor.reference.retry']! }));
    await loadedSlot();
    expect(screen.queryByTestId('product-slot-read-error')).toBeNull();
  });

  it('below Global the slot shows the product’s value read-only, and says where it is changed', async () => {
    open({ url: `/catalog/products/${PRODUCT_ID}?scope=channel&channel=${CH_RETAIL}&tab=details` });
    const slot = await screen.findByTestId('slot-erp-name');
    await waitFor(() => expect(slot).toHaveValue('DR-1'));
    expect(slot).toHaveAttribute('readonly');
    expect(screen.getByTestId('product-slot-global-note')).toHaveTextContent(en['productEditor.slots.globalOnly']!);
  });

  it('Discard on a scope switch drops a staged slot value; nothing is saved', async () => {
    open();
    const slot = await loadedSlot();
    fireEvent.change(slot, { target: { value: 'DR-5' } });
    fireEvent.change(screen.getByLabelText(en['productEditor.scope.channelSelect']!), { target: { value: CH_RETAIL } });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: core['form.unsavedChanges.discard']! }));
    await waitFor(() => expect(screen.getByTestId('slot-erp-name')).toHaveValue('DR-1'));
    expect(patches()).toHaveLength(0);
  });
});

/**
 * `specs/197-universal-record-tabs/` WP-14 (P4, FR-050 – FR-052; User Story 8): the slot module
 * anchors a slot field of `product.edit` to its own contributed tab. The editor renders that
 * panel inside the product's declared form, so `ContributedTabFields` places the field there; its
 * value rides in the same `PATCH`, and a refusal of it opens the tab.
 */
function CreditPanel(): ReactNode {
  return (
    <div>
      <p>credit panel</p>
      <ContributedTabFields />
    </div>
  );
}

const TAB_SLOT: AdminFieldContribution = { ...SLOT, anchor: { tab: `${SLOT_MODULE}.erp`, position: 'start' } };
const TAB_REGISTRY = [
  {
    moduleId: SLOT_MODULE,
    contributions: {
      zones: [
        recordTabComponent('product.editor.tabs', () => Promise.resolve({ default: CreditPanel }), {
          tab: { id: `${SLOT_MODULE}.erp`, labelKey: 'slot.erpTab' },
          weight: 100,
        }),
      ],
      fields: [TAB_SLOT],
    },
  },
];

function openOnTab(url = `/catalog/products/${PRODUCT_ID}?scope=global&tab=${SLOT_MODULE}.erp`): void {
  setUpEditorApi({
    read,
    extra: (path) => (path === SLOT_READ ? { data: { id: PRODUCT_ID, extensions: { [SLOT_MODULE]: { erpName: 'DR-1' } } } } : undefined),
  });
  api.put.mockImplementation(async (path: string) => (path.endsWith('/scoped-values') ? { ...read({ level: 'global' }), warnings: [] } : { data: null }));
  renderEditor(ProductEditor, { url, contributions: TAB_REGISTRY as never, present: [SLOT_MODULE] });
}

describe('a product slot field on a contributed tab (spec 197 WP-14, layer 2b, P4)', () => {
  it('renders on its tab, not in Details, and saves in the product PATCH', async () => {
    openOnTab();
    api.patch.mockResolvedValue({ data: { id: PRODUCT_ID, extensions: { [SLOT_MODULE]: { erpName: 'DR-2' } } }, warnings: [], version: '8' });
    const slot = await loadedSlot();
    expect(document.getElementById('product-tabpanel')).toContainElement(slot);
    expect(screen.getByText('credit panel')).toBeInTheDocument();
    fireEvent.change(slot, { target: { value: 'DR-2' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Save 1 change/ }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]![1]).toEqual({ version: '7', extensions: { [SLOT_MODULE]: { erpName: 'DR-2' } } });
  });

  it('a refusal of the value saved from Details opens the tab and focuses the field (FR-052)', async () => {
    openOnTab();
    api.patch.mockRejectedValue(
      apiError(422, 'FIELD_SLOT_INPUT_INVALID', [{ path: `extensions.${SLOT_MODULE}.erpName`, message: 'An ERP name is at most 8 characters.' }]),
    );
    fireEvent.change(await loadedSlot(), { target: { value: 'FAR-TOO-LONG' } });
    fireEvent.click(screen.getByRole('tab', { name: en['productEditor.tab.details']! }));
    await waitFor(() => expect(screen.queryByTestId('slot-erp-name')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: /^Save 1 change/ }));

    expect(await screen.findByText('An ERP name is at most 8 characters.')).toBeInTheDocument();
    const slot = screen.getByTestId('slot-erp-name');
    expect(document.getElementById('product-tabpanel')).toContainElement(slot);
    expect(slot).toHaveAttribute('aria-invalid', 'true');
    expect(slot).toHaveValue('FAR-TOO-LONG');
    await waitFor(() => expect(document.activeElement).toBe(slot));
  });
});
