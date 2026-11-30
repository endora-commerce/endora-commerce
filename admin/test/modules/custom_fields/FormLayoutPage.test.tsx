import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { FormLayoutListResponse } from '@endora-commerce/contracts';
import { expectNoAxeViolations } from '../../helpers/axe';
import { CORE_EN, currentPath, detail, renderFormLayoutRoutes, tr } from './form-layout-harness';

/**
 * `specs/193-admin-form-extensions/` WP-L2 — the list, `/custom-fields/forms`
 * (FR-096): every declared form, named in the operator's words, how many of
 * its fields the operator changed, and whether its module is switched off
 * (FR-098: the rows are kept and listed).
 */

const client = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));

vi.mock('../../../../packages/modules/custom_fields/src/admin/api/form-layout-client', () => ({
  formLayoutClient: {
    list: (...args: unknown[]) => client.list(...args),
    get: (...args: unknown[]) => client.get(...args),
    set: vi.fn(),
    reset: vi.fn(),
    undo: vi.fn(),
  },
}));

const { FormLayoutPage } = await import('../../../../packages/modules/custom_fields/src/admin/pages/FormLayoutPage');
const { FormLayoutEditorPage } = await import('../../../../packages/modules/custom_fields/src/admin/pages/FormLayoutEditorPage');
const SCREENS = { FormLayoutPage, FormLayoutEditorPage };

const LIST: FormLayoutListResponse = {
  forms: [
    { id: 'organization.create', fieldSet: 'organization', ownerPresent: true, overrideCount: 0 },
    { id: 'organization.edit', fieldSet: 'organization', ownerPresent: true, overrideCount: 3 },
    { id: 'opportunity.edit', fieldSet: 'opportunity', ownerPresent: false, overrideCount: 1 },
    { id: 'widget.quick', fieldSet: 'widget', ownerPresent: true, overrideCount: 0 },
  ],
};

beforeEach(() => {
  client.list.mockReset();
  client.get.mockReset();
  client.list.mockResolvedValue(LIST);
  client.get.mockResolvedValue(detail());
});

const open = (): void => {
  renderFormLayoutRoutes(SCREENS, { initialEntries: ['/custom-fields/forms'] });
};

describe('the form layout list (FR-096)', () => {
  it('names each form by its record and its form, with its changes and its module’s state', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: tr('formLayout.title') })).toBeInTheDocument();
    const edit = await screen.findByRole('row', { name: /Organization: edit/u });
    expect(within(edit).getByText('3')).toBeInTheDocument();
    expect(within(edit).getByText(tr('formLayout.list.ownerPresent'))).toBeInTheDocument();
    const off = screen.getByRole('row', { name: /Opportunity: edit/u });
    expect(within(off).getByText(tr('formLayout.list.ownerAbsent'))).toBeInTheDocument();
    // A record or form the screen has no words for is shown as itself, never as a missing key.
    expect(screen.getByRole('row', { name: /widget: quick/u })).toBeInTheDocument();
    expect(screen.getByText(tr('formLayout.list.count', { count: 4 }))).toBeInTheDocument();
  });

  it('opens a form’s editor from its row', async () => {
    open();
    fireEvent.click(await screen.findByRole('link', { name: 'Organization: edit' }));
    await waitFor(() => expect(currentPath()).toBe('/custom-fields/forms/organization.edit'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Organization: edit' })).toBeInTheDocument();
  });

  it('says when no module declares a form', async () => {
    client.list.mockResolvedValue({ forms: [] });
    open();
    expect(await screen.findByText(tr('formLayout.list.empty'))).toBeInTheDocument();
  });

  it('says a failed read and offers Retry', async () => {
    client.list.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL' as never, message: 'The server is down.' } }));
    open();
    expect(await screen.findByText('The server is down.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: CORE_EN['common.action.retry']! }));
    expect(await screen.findByRole('row', { name: /Organization: edit/u })).toBeInTheDocument();
  });

  it('has no axe violations (T068)', async () => {
    open();
    await screen.findByRole('row', { name: /Organization: edit/u });
    await expectNoAxeViolations(document.body);
  });
});
