import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { expectNoAxeViolations } from '../../helpers/axe';
import type { EffectiveFieldRule } from '@endora-commerce/contracts';

/**
 * Issue #1516 (UX audit 2026-11-17, SALES-14) — the Organization screen's members are one
 * section: the list as plain rows, one *Add member* button that opens a dialog choosing
 * between an invitation and creating the account now (the password and the names are asked
 * for only on the second), editing a member — its role included — in a dialog, and Remove
 * asked before it applies. It replaces three cards (invite, direct add, members) and a
 * bordered edit box drawn inside the members card.
 *
 * The member endpoints are the ones feature 170 ships; only the screen changed.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();
const deleteSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

// Sibling panels with data chains of their own; none is under test here.
vi.mock('../../../../packages/modules/organizations/src/admin/panels/FulfilmentStrategyPanel', () => ({
  FulfilmentStrategyPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/panels/ModerationActionsPanel', () => ({
  ModerationActionsPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/panels/ApplicablePriceListsPanel', () => ({
  ApplicablePriceListsPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/panels/HierarchyPanel', () => ({ HierarchyPanel: () => null }));
vi.mock('../../../../packages/modules/organizations/src/admin/panels/VatValidationPanel', () => ({
  VatValidationPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/panels/RestrictionsPanel', () => ({
  RestrictionsPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/panels/SalesChannelsPanel', () => ({
  SalesChannelsPanel: () => null,
}));
vi.mock('../../../../packages/modules/organizations/src/admin/components/OrganizationSalesRepsTab', () => ({
  OrganizationSalesRepsTab: () => null,
}));

const { OrganizationDetail } = await import(
  '../../../../packages/modules/organizations/src/admin/pages/OrganizationDetail'
);
const { ApiError, EffectiveFormsProvider } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
  '@endora-commerce/admin-kit/lib',
);

const CORE_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const OWN_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/modules/organizations/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const LIFECYCLE_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/platform/src/lifecycle/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const bundle = { core: CORE_EN, organizations: OWN_EN, _lifecycle: LIFECYCLE_EN };
const lifecycle = (key: string, vars: Record<string, string | number> = {}): string => {
  const value = LIFECYCLE_EN[key];
  if (value === undefined) throw new Error(`missing _lifecycle key ${key}`);
  return Object.entries(vars).reduce((text, [name, v]) => text.replace(`{${name}}`, String(v)), value);
};
const core = (key: string): string => {
  const value = CORE_EN[key];
  if (value === undefined) throw new Error(`missing core key ${key}`);
  return value;
};
const own = (key: string, vars: Record<string, string> = {}): string => {
  const value = OWN_EN[key];
  if (value === undefined) throw new Error(`missing organizations key ${key}`);
  return Object.entries(vars).reduce((text, [name, v]) => text.replace(`{${name}}`, v), value);
};

const ORG_ID = '00000000-0000-4000-8000-0000000000a1';
const ORG_URL = `/api/v1/admin/organizations/${ORG_ID}`;
const UPDATED_AT = '2026-05-01T09:00:00.000Z';
const NEWER = '2026-05-01T09:05:00.000Z';
const ADMIN_ROLE = '00000000-0000-4000-8000-000000000001';
const BUYER_ROLE = '00000000-0000-4000-8000-000000000003';
const ADA = '00000000-0000-4000-8000-0000000000c1';
const BEA = '00000000-0000-4000-8000-0000000000c2';

const ADMINISTRATOR = { id: ADMIN_ROLE, name: 'Administrator', kind: 'administrator' };
const BUYER = { id: BUYER_ROLE, name: 'Junior buyer', kind: 'custom' };

function member(id: string, email: string, role: { id: string; name: string; kind: string }, updatedAt = UPDATED_AT) {
  return {
    id,
    email,
    firstName: email.split('@')[0],
    lastName: 'Doe',
    subtreeRollupEnabled: false,
    organizationRole: role,
    emailVerifiedAt: null,
    twoFactorEnabled: false,
    lastLoginAt: null,
    createdAt: UPDATED_AT,
    updatedAt,
  };
}

function org(overrides: Record<string, unknown> = {}) {
  return {
    id: ORG_ID,
    name: 'Acme',
    legalName: null,
    taxId: '1234567890',
    status: 'active',
    vatStatus: 'vat_payer',
    isPersonal: false,
    registeredAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    orderConfirmationEmails: [],
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    customFieldValues: {},
    parentId: null,
    members: [member(ADA, 'ada@acme.test', ADMINISTRATOR), member(BEA, 'bea@acme.test', BUYER)],
    updatedAt: UPDATED_AT,
    ...overrides,
  };
}

let detail: ReturnType<typeof org>;

function renderDetail(
  permissions: readonly string[] = ['customers:read', 'customers:manage'],
  first = org(),
  /** Issue #2115: the `customer_account` rules the effective forms serve; absent mounts no provider. */
  customerAccountRules?: readonly EffectiveFieldRule[],
): ReturnType<typeof renderWithI18n> {
  detail = first;
  getSpy.mockImplementation((path: string) => {
    if (path === ORG_URL) return Promise.resolve({ data: detail });
    if (path.startsWith('/api/v1/admin/warehouses')) return Promise.resolve({ items: [] });
    return Promise.resolve({ data: [] });
  });
  const page = (
    <MemoryRouter initialEntries={[`/organizations/${ORG_ID}?tab=members`]}>
      <Routes>
        <Route path="/organizations/:id" element={<OrganizationDetail />} />
      </Routes>
    </MemoryRouter>
  );
  return renderWithI18n(
    withSession(
      customerAccountRules === undefined ? (
        page
      ) : (
        <EffectiveFormsProvider initial={{ forms: [], fieldSets: [{ id: 'customer_account', fields: [...customerAccountRules] }] }}>
          {page}
        </EffectiveFormsProvider>
      ),
      {
        session: adminSession({ permissions }),
        presence: modulePresence({ present: ['organizations'] }),
        contributions: [],
      },
    ),
    bundle,
  );
}

function membersSection(): HTMLElement {
  return screen.getByRole('region', { name: new RegExp(`^${core('organizations.detail.membersCard')}`) });
}

async function openAdd(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: own('members.add') }));
  return screen.findByRole('dialog', { name: own('members.add') });
}

async function openEdit(email: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: own('members.row.edit', { email }) }));
  return screen.findByRole('dialog', { name: core('organizations.detail.editMember') });
}

/** A field by its label, the required asterisk (hidden from assistive technology) aside. */
function labelPattern(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\*)?$`);
}

function byLabel(container: HTMLElement, text: string): HTMLInputElement {
  return within(container).getByLabelText(labelPattern(text)) as HTMLInputElement;
}

function field(dialog: HTMLElement, key: string): HTMLInputElement {
  return byLabel(dialog, core(key));
}

function apiError(status: number, code: string, message: string): Error {
  return new ApiError(status, { error: { code, message, requestId: 'r' } } as never);
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  patchSpy.mockReset();
  deleteSpy.mockReset();
  postSpy.mockResolvedValue({ data: {} });
  patchSpy.mockResolvedValue({ data: {} });
  deleteSpy.mockResolvedValue(undefined);
});

describe('OrganizationDetail — one Members section (SALES-14)', () => {
  it('is one section of plain rows with one Add member button, and no invite or direct-add card', async () => {
    renderDetail();
    await screen.findByText('ada@acme.test');

    const section = membersSection();
    expect(within(section).getByRole('button', { name: own('members.add') })).toBeInTheDocument();
    expect(within(section).queryByRole('table')).toBeNull();
    const rows = within(section).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[1]!).getByText('Junior buyer')).toBeInTheDocument();
    // No edit box above the list, and no forms of their own beside it.
    expect(screen.queryByLabelText(labelPattern(core('organizations.detail.tempPassword')))).toBeNull();
    expect(screen.queryByText(core('organizations.detail.editMember'))).toBeNull();
    expect(screen.queryByText('Invite member')).toBeNull();
    expect(screen.queryByText('Direct add member')).toBeNull();
  });

  it('asks for the password and the names only when the account is created now', async () => {
    renderDetail();
    const dialog = await openAdd();

    const invite = within(dialog).getByRole('radio', { name: own('members.add.invite') });
    const create = within(dialog).getByRole('radio', { name: own('members.add.create') });
    // The invitation is the recommended default: the member sets their own password.
    expect(invite).toBeChecked();
    expect(field(dialog, 'organizations.detail.email')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(labelPattern(core('organizations.detail.tempPassword')))).toBeNull();
    expect(within(dialog).queryByLabelText(labelPattern(core('organizations.detail.firstName')))).toBeNull();
    expect(within(dialog).getByRole('button', { name: core('organizations.detail.sendInvite') })).toBeInTheDocument();

    fireEvent.click(create);
    expect(field(dialog, 'organizations.detail.tempPassword')).toBeInTheDocument();
    expect(field(dialog, 'organizations.detail.firstName')).toBeInTheDocument();
    expect(field(dialog, 'organizations.detail.lastName')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: core('organizations.detail.createMember') })).toBeInTheDocument();

    fireEvent.click(invite);
    expect(within(dialog).queryByLabelText(labelPattern(core('organizations.detail.tempPassword')))).toBeNull();
  });

  it('checks the form on submit, says what is missing at each field, and sends nothing', async () => {
    renderDetail();
    const dialog = await openAdd();

    fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.sendInvite') }));
    const email = field(dialog, 'organizations.detail.email');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription(own('members.error.emailRequired'));

    fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
    fireEvent.change(email, { target: { value: ' fay@acme.test ' } });
    fireEvent.change(field(dialog, 'organizations.detail.tempPassword'), { target: { value: 'short' } });
    fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.createMember') }));
    expect(field(dialog, 'organizations.detail.tempPassword')).toHaveAccessibleDescription(own('members.error.passwordShort'));
    expect(field(dialog, 'organizations.detail.firstName')).toHaveAttribute('aria-invalid', 'true');
    expect(field(dialog, 'organizations.detail.email')).not.toHaveAttribute('aria-invalid');
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('keeps a refused add in the dialog, with what was typed, and closes on success with the page told', async () => {
    postSpy.mockRejectedValueOnce(apiError(409, 'EMAIL_ALREADY_IN_ORGANIZATION', 'This email already belongs to a member.'));
    renderDetail();
    const dialog = await openAdd();

    fireEvent.change(field(dialog, 'organizations.detail.email'), { target: { value: 'bea@acme.test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.sendInvite') }));
    expect(await within(dialog).findByText('This email already belongs to a member.')).toBeInTheDocument();
    expect(field(dialog, 'organizations.detail.email')).toHaveValue('bea@acme.test');

    fireEvent.change(field(dialog, 'organizations.detail.email'), { target: { value: 'dan@acme.test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.sendInvite') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(core('organizations.detail.info.invited'))).toBeInTheDocument();
  });

  it('edits the profile and the role in one dialog, the role write gated by the profile write\'s version', async () => {
    patchSpy.mockImplementation((path: string) =>
      Promise.resolve({ data: path.endsWith('/role') ? {} : member(BEA, 'bee@acme.test', BUYER, NEWER) }),
    );
    renderDetail();
    const dialog = await openEdit('bea@acme.test');

    const save = within(dialog).getByRole('button', { name: core('organizations.detail.save') });
    // Nothing changed yet: nothing to save.
    expect(save).toBeDisabled();
    fireEvent.change(field(dialog, 'organizations.detail.email'), { target: { value: 'bee@acme.test' } });
    fireEvent.change(byLabel(dialog, core('organizations.detail.role')), { target: { value: ADMIN_ROLE } });
    fireEvent.click(save);

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(2));
    expect(patchSpy.mock.calls[0]).toEqual([
      `${ORG_URL}/members/${BEA}`,
      { firstName: 'bea', lastName: 'Doe', email: 'bee@acme.test', expectedUpdatedAt: UPDATED_AT },
    ]);
    expect(patchSpy.mock.calls[1]).toEqual([`${ORG_URL}/members/${BEA}/role`, { roleId: ADMIN_ROLE, expectedUpdatedAt: NEWER }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('sends only the profile when only the profile changed', async () => {
    renderDetail();
    const dialog = await openEdit('bea@acme.test');
    fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: 'Beatrix' } });
    fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy.mock.calls[0]?.[0]).toBe(`${ORG_URL}/members/${BEA}`);
  });

  it('on a version conflict keeps the dialog open on the member\'s current values and says so', async () => {
    patchSpy.mockRejectedValueOnce(apiError(409, 'VERSION_CONFLICT', 'stale'));
    renderDetail();
    const dialog = await openEdit('bea@acme.test');
    // Someone else renamed her meanwhile; the re-read answers that.
    detail = org({ members: [member(ADA, 'ada@acme.test', ADMINISTRATOR), { ...member(BEA, 'bea@acme.test', BUYER, NEWER), firstName: 'Bianca' }] });
    fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: 'Beatrix' } });
    fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));

    expect(await within(dialog).findByText(own('members.edit.conflict'))).toBeInTheDocument();
    await waitFor(() => expect(field(dialog, 'organizations.detail.firstName')).toHaveValue('Bianca'));
  });

  it('asks before removing a member, naming them, and removes nothing on Cancel', async () => {
    renderDetail();
    await screen.findByText('bea@acme.test');

    fireEvent.click(screen.getByRole('button', { name: own('members.row.remove', { email: 'bea@acme.test' }) }));
    const question = await answerConfirm(false);
    expect(question).toHaveTextContent('bea@acme.test');
    expect(deleteSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: own('members.row.remove', { email: 'bea@acme.test' }) }));
    await answerConfirm(true);
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${ORG_URL}/members/${BEA}`));
    expect(await screen.findByText(core('organizations.detail.info.memberRemoved'))).toBeInTheDocument();
  });

  describe('focus after a member is removed (useConfirmDialog returnFocusTo)', () => {
    const CAL = '00000000-0000-4000-8000-0000000000c3';
    const removeAndReread = async (email: string, id: string): Promise<void> => {
      deleteSpy.mockImplementationOnce(() => {
        detail = { ...detail, members: detail.members.filter((m) => m.id !== id) };
        return Promise.resolve(undefined);
      });
      fireEvent.click(screen.getByRole('button', { name: own('members.row.remove', { email }) }));
      await answerConfirm(true);
      await waitFor(() => expect(screen.queryByText(email)).toBeNull());
    };

    it('lands on the next row\'s Edit, not on the page, once the row is gone', async () => {
      renderDetail(undefined, org({
        members: [
          member(ADA, 'ada@acme.test', ADMINISTRATOR),
          member(BEA, 'bea@acme.test', BUYER),
          member(CAL, 'cal@acme.test', BUYER),
        ],
      }));
      await screen.findByText('bea@acme.test');
      await removeAndReread('bea@acme.test', BEA);
      await waitFor(() => expect(screen.getByRole('button', { name: own('members.row.edit', { email: 'cal@acme.test' }) })).toHaveFocus());
    });

    it('lands on the previous row\'s Edit when the last row is removed', async () => {
      renderDetail();
      await screen.findByText('bea@acme.test');
      await removeAndReread('bea@acme.test', BEA);
      await waitFor(() => expect(screen.getByRole('button', { name: own('members.row.edit', { email: 'ada@acme.test' }) })).toHaveFocus());
    });

    it('lands on Add member in the empty state when the only member is removed', async () => {
      renderDetail(undefined, org({ members: [member(BEA, 'bea@acme.test', BUYER)] }));
      await screen.findByText('bea@acme.test');
      await removeAndReread('bea@acme.test', BEA);
      await waitFor(() => expect(screen.getByRole('button', { name: own('members.add') })).toHaveFocus());
    });
  });

  // Issue #1499 (SALES-17, DEC-12 a) — a member write's result is said right above the
  // Members section the operator acted in, in a region mounted empty from the first
  // render, not as a success banner at the top of the page.
  it('says a member write\'s result at the Members section, not in a banner at the top', async () => {
    renderDetail();
    await screen.findByText('bea@acme.test');
    const section = membersSection();
    const region = section.previousElementSibling as HTMLElement | null;
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('role', 'status');
    expect(region!.textContent).toBe('');

    fireEvent.click(screen.getByRole('button', { name: own('members.row.remove', { email: 'bea@acme.test' }) }));
    await answerConfirm(true);
    await waitFor(() => expect(region).toHaveTextContent(core('organizations.detail.info.memberRemoved')));
    expect(document.querySelector('[data-slot="alert"][data-variant="success"]')).toBeNull();
  });

  it('keeps a refused remove in the confirmation, where the operator is looking', async () => {
    deleteSpy.mockRejectedValueOnce(apiError(409, 'LAST_ADMINISTRATOR', 'The last administrator cannot be removed.'));
    renderDetail();
    await screen.findByText('bea@acme.test');

    fireEvent.click(screen.getByRole('button', { name: own('members.row.remove', { email: 'bea@acme.test' }) }));
    const dialog = await answerConfirm(true);
    expect(await within(dialog).findByText('The last administrator cannot be removed.')).toBeInTheDocument();
  });

  it('offers no member writes without customers:manage', async () => {
    renderDetail(['customers:read']);
    await screen.findByText('bea@acme.test');

    expect(screen.queryByRole('button', { name: own('members.add') })).toBeNull();
    expect(screen.queryByRole('button', { name: own('members.row.edit', { email: 'bea@acme.test' }) })).toBeNull();
    expect(screen.queryByRole('button', { name: own('members.row.remove', { email: 'bea@acme.test' }) })).toBeNull();
  });

  it('offers no Add member on a personal Organization, and says why', async () => {
    renderDetail(undefined, org({ isPersonal: true, members: [member(ADA, 'ada@acme.test', ADMINISTRATOR)] }));
    await screen.findByText('ada@acme.test');

    expect(screen.queryByRole('button', { name: own('members.add') })).toBeNull();
    expect(within(membersSection()).getByText(own('members.personal'))).toBeInTheDocument();
  });

  it('shows an empty state with the add action when the Organization has no members', async () => {
    renderDetail(undefined, org({ members: [] }));

    expect(await screen.findByText(own('members.empty.title'))).toBeInTheDocument();
    expect(within(membersSection()).getAllByRole('button', { name: own('members.add') }).length).toBeGreaterThan(0);
  });

  // Issue #2105 item 2 — a refusal that names a profile field is said at that field, not only
  // as the envelope's sentence (`specs/193-admin-form-extensions/` `contracts/field-rules.md` §6).
  describe('a refusal naming a field is said at the field (#2105)', () => {
    function fieldError(status: number, code: string, message: string, details: readonly Record<string, unknown>[]): Error {
      return new ApiError(status, { error: { code, message, requestId: 'r', details } } as never);
    }

    it('maps a 403 FIELD_WRITE_FORBIDDEN on the profile edit to the field it names', async () => {
      patchSpy.mockRejectedValueOnce(
        fieldError(403, 'FIELD_WRITE_FORBIDDEN', 'You may not change one or more fields.', [
          { path: 'firstName', permission: 'acme:names', reason: 'missing-permission', message: 'You do not hold the permission this field requires.' },
        ]),
      );
      renderDetail();
      const dialog = await openEdit('bea@acme.test');
      fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: 'Beatrix' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));

      const firstName = field(dialog, 'organizations.detail.firstName');
      await waitFor(() => expect(firstName).toHaveAttribute('aria-invalid', 'true'));
      expect(firstName).toHaveAccessibleDescription('You do not hold the permission this field requires.');
      expect(field(dialog, 'organizations.detail.lastName')).not.toHaveAttribute('aria-invalid');
      // The dialog stays open with what was typed.
      expect(firstName).toHaveValue('Beatrix');
    });

    it('clears a field\'s refusal once the operator changes that field', async () => {
      patchSpy.mockRejectedValueOnce(
        fieldError(422, 'FIELD_RULE_VIOLATION', 'One or more fields break a rule.', [
          { path: 'lastName', code: 'maxLength', message: 'Too long.' },
        ]),
      );
      renderDetail();
      const dialog = await openEdit('bea@acme.test');
      fireEvent.change(field(dialog, 'organizations.detail.lastName'), { target: { value: 'Doe-Doe' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));

      const lastName = field(dialog, 'organizations.detail.lastName');
      await waitFor(() => expect(lastName).toHaveAccessibleDescription('Too long.'));
      fireEvent.change(lastName, { target: { value: 'Doe' } });
      expect(lastName).not.toHaveAttribute('aria-invalid');
    });

    it('maps a field rule and a request validation failure on the create way to their fields', async () => {
      postSpy.mockRejectedValueOnce(
        fieldError(422, 'FIELD_RULE_VIOLATION', 'One or more fields break a rule.', [
          { path: 'lastName', code: 'pattern', message: 'Letters only.' },
          { path: 'email', issue: 'Invalid email address' },
        ]),
      );
      renderDetail();
      const dialog = await openAdd();
      fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
      fireEvent.change(field(dialog, 'organizations.detail.email'), { target: { value: 'fay@acme.test' } });
      fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: 'Fay' } });
      fireEvent.change(field(dialog, 'organizations.detail.lastName'), { target: { value: 'D0e' } });
      fireEvent.change(field(dialog, 'organizations.detail.tempPassword'), { target: { value: 'a-long-enough-pass' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.createMember') }));

      await waitFor(() => expect(field(dialog, 'organizations.detail.lastName')).toHaveAccessibleDescription('Letters only.'));
      expect(field(dialog, 'organizations.detail.email')).toHaveAccessibleDescription('Invalid email address');
      expect(field(dialog, 'organizations.detail.firstName')).not.toHaveAttribute('aria-invalid');
    });
  });

  // Issue #2116 review — a refusal said on the create way's names and password belongs to that
  // way: switching to the invitation and back must not show it again.
  it('clears the create way\'s field refusals when the way is switched', async () => {
    postSpy.mockRejectedValueOnce(
      new ApiError(422, {
        error: {
          code: 'FIELD_RULE_VIOLATION',
          message: 'One or more fields break a rule.',
          requestId: 'r',
          details: [
            { path: 'firstName', code: 'pattern', message: 'Letters only.' },
            { path: 'password', issue: 'Too weak' },
          ],
        },
      } as never),
    );
    renderDetail();
    const dialog = await openAdd();
    fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
    fireEvent.change(field(dialog, 'organizations.detail.email'), { target: { value: 'fay@acme.test' } });
    fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: 'F4y' } });
    fireEvent.change(field(dialog, 'organizations.detail.lastName'), { target: { value: 'Doe' } });
    fireEvent.change(field(dialog, 'organizations.detail.tempPassword'), { target: { value: 'a-long-enough-pass' } });
    fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.createMember') }));
    await waitFor(() => expect(field(dialog, 'organizations.detail.firstName')).toHaveAccessibleDescription('Letters only.'));
    expect(field(dialog, 'organizations.detail.tempPassword')).toHaveAccessibleDescription('Too weak');

    fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.invite') }));
    fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
    expect(field(dialog, 'organizations.detail.firstName')).not.toHaveAttribute('aria-invalid');
    expect(field(dialog, 'organizations.detail.tempPassword')).not.toHaveAttribute('aria-invalid');
  });

  // Issue #2115, D-300.90 — the dialogs edit `customer_account`'s e-mail and names without
  // being a declared form; the effective forms' `fieldSets` give them the server-enforced
  // rules, read-only worked out from the session's permissions.
  describe('the customer_account rules the server enforces (#2115, D-300.90)', () => {
    const MANAGE = ['customers:read', 'customers:manage'];
    const GUARDED: EffectiveFieldRule[] = [
      { key: 'lastName', writePermission: 'acme:names', overriddenBy: [{ module: 'acme', origin: 'deployment', kinds: ['writePermission'] }] },
    ];

    function fillCreate(dialog: HTMLElement, values: { firstName?: string } = {}): void {
      fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
      fireEvent.change(field(dialog, 'organizations.detail.email'), { target: { value: 'fay@acme.test' } });
      fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: values.firstName ?? 'Fay' } });
      const lastName = field(dialog, 'organizations.detail.lastName');
      if (!lastName.readOnly) fireEvent.change(lastName, { target: { value: 'Doe' } });
      fireEvent.change(field(dialog, 'organizations.detail.tempPassword'), { target: { value: 'a-long-enough-pass' } });
    }

    it('shows a guarded field read-only in the edit dialog without its code, and editable with it', async () => {
      const view = renderDetail(MANAGE, org(), GUARDED);
      let dialog = await openEdit('bea@acme.test');
      expect(field(dialog, 'organizations.detail.lastName')).toHaveAttribute('readonly');
      expect(field(dialog, 'organizations.detail.firstName')).not.toHaveAttribute('readonly');
      fireEvent.change(field(dialog, 'organizations.detail.lastName'), { target: { value: 'Smith' } });
      expect(field(dialog, 'organizations.detail.lastName')).toHaveValue('Doe');
      view.unmount();

      renderDetail([...MANAGE, 'acme:names'], org(), GUARDED);
      dialog = await openEdit('bea@acme.test');
      expect(field(dialog, 'organizations.detail.lastName')).not.toHaveAttribute('readonly');
    });

    it('shows a guarded field read-only on the create way without its code, and editable with it', async () => {
      const view = renderDetail(MANAGE, org(), GUARDED);
      let dialog = await openAdd();
      fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
      expect(field(dialog, 'organizations.detail.lastName')).toHaveAttribute('readonly');
      expect(field(dialog, 'organizations.detail.firstName')).not.toHaveAttribute('readonly');
      view.unmount();

      renderDetail([...MANAGE, 'acme:names'], org(), GUARDED);
      dialog = await openAdd();
      fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
      expect(field(dialog, 'organizations.detail.lastName')).not.toHaveAttribute('readonly');
    });

    it('blocks a create whose required field is read-only, saying why under it, and sends nothing', async () => {
      renderDetail(MANAGE, org(), GUARDED);
      const dialog = await openAdd();
      fillCreate(dialog);
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.createMember') }));

      const lastName = field(dialog, 'organizations.detail.lastName');
      await waitFor(() => expect(lastName).toHaveAttribute('aria-invalid', 'true'));
      expect(lastName).toHaveAccessibleDescription(lifecycle('errors.FIELD_WRITE_FORBIDDEN'));
      expect(postSpy).not.toHaveBeenCalled();
    });

    it('drops the create way\'s rule sentence on the e-mail when the way switches to the invitation', async () => {
      renderDetail(MANAGE, org(), [{ key: 'email', writePermission: 'acme:mail', overriddenBy: [] }]);
      const dialog = await openAdd();
      fillCreate(dialog);
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.createMember') }));
      await waitFor(() => expect(field(dialog, 'organizations.detail.email')).toHaveAccessibleDescription(lifecycle('errors.FIELD_WRITE_FORBIDDEN')));

      fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.invite') }));
      expect(field(dialog, 'organizations.detail.email')).not.toHaveAttribute('aria-invalid');
      expect(field(dialog, 'organizations.detail.email')).not.toHaveAttribute('readonly');
    });

    it('leaves the invitation alone: it writes no account, so a guarded e-mail stays editable', async () => {
      renderDetail(MANAGE, org(), [{ key: 'email', writePermission: 'acme:mail', overriddenBy: [] }]);
      const dialog = await openAdd();
      const email = field(dialog, 'organizations.detail.email');
      expect(email).not.toHaveAttribute('readonly');
      fireEvent.change(email, { target: { value: 'dan@acme.test' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.sendInvite') }));
      await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    });

    it('says a client rule violation under the field, as the server would, and sends nothing', async () => {
      renderDetail(MANAGE, org(), [{ key: 'email', validation: { maxLength: 15 }, overriddenBy: [] }]);
      const dialog = await openEdit('bea@acme.test');
      fireEvent.change(field(dialog, 'organizations.detail.email'), { target: { value: 'beatrix.long@acme.test' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));

      const email = field(dialog, 'organizations.detail.email');
      await waitFor(() => expect(email).toHaveAttribute('aria-invalid', 'true'));
      expect(email).toHaveAccessibleDescription(expect.stringContaining(lifecycle('fieldRules.too_long', { limit: 15 })));
      expect(patchSpy).not.toHaveBeenCalled();
    });

    it('checks a violation on the create way too, beside the dialog\'s own checks', async () => {
      renderDetail(MANAGE, org(), [{ key: 'firstName', validation: { minLength: 3 }, overriddenBy: [] }]);
      const dialog = await openAdd();
      fillCreate(dialog, { firstName: 'Fa' });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.createMember') }));

      await waitFor(() =>
        expect(field(dialog, 'organizations.detail.firstName')).toHaveAccessibleDescription(lifecycle('fieldRules.too_short', { limit: 3 })),
      );
      expect(postSpy).not.toHaveBeenCalled();
    });

    it('evaluates a requiredWhen over the dialog\'s own keys, and skips one reading any other key', async () => {
      const inside: EffectiveFieldRule = { key: 'firstName', requiredWhen: { field: 'lastName', op: 'isNotEmpty' }, overriddenBy: [] };
      const view = renderDetail(MANAGE, org(), [inside]);
      let dialog = await openEdit('bea@acme.test');
      fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: '' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));
      await waitFor(() => expect(field(dialog, 'organizations.detail.firstName')).toHaveAccessibleDescription(lifecycle('fieldRules.required')));
      expect(patchSpy).not.toHaveBeenCalled();
      view.unmount();

      // `phone` is no field of this dialog: the condition is the server's to judge.
      const outside: EffectiveFieldRule = {
        key: 'firstName',
        requiredWhen: { all: [{ field: 'lastName', op: 'isNotEmpty' }, { field: 'phone', op: 'isEmpty' }] },
        overriddenBy: [],
      };
      renderDetail(MANAGE, org(), [outside]);
      dialog = await openEdit('bea@acme.test');
      fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: '' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));
      await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
      expect(patchSpy.mock.calls[0]?.[1]).toMatchObject({ firstName: '' });
    });

    it('judges each served requiredWhen contribution on its own: keeps one over its keys, skips one reading any other (#2129)', async () => {
      // `phone` is no field of this dialog, and `phone isEmpty` would hold: only that contribution is the server's.
      const outside = { field: 'phone', op: 'isEmpty' } as const;
      const kept: EffectiveFieldRule = {
        key: 'firstName',
        requiredWhenConditions: [outside, { field: 'lastName', op: 'isNotEmpty' }],
        requiredWhen: { any: [outside, { field: 'lastName', op: 'isNotEmpty' }] },
        overriddenBy: [],
      };
      const view = renderDetail(MANAGE, org(), [kept]);
      let dialog = await openEdit('bea@acme.test');
      fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: '' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));
      await waitFor(() => expect(field(dialog, 'organizations.detail.firstName')).toHaveAccessibleDescription(lifecycle('fieldRules.required')));
      expect(patchSpy).not.toHaveBeenCalled();
      view.unmount();

      const skipped: EffectiveFieldRule = {
        key: 'firstName',
        requiredWhenConditions: [outside, { field: 'lastName', op: 'isEmpty' }],
        requiredWhen: { any: [outside, { field: 'lastName', op: 'isEmpty' }] },
        overriddenBy: [],
      };
      renderDetail(MANAGE, org(), [skipped]);
      dialog = await openEdit('bea@acme.test');
      fireEvent.change(field(dialog, 'organizations.detail.firstName'), { target: { value: '' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));
      await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
      expect(patchSpy.mock.calls[0]?.[1]).toMatchObject({ firstName: '' });
    });

    it('behaves as before when the server serves no rule for the set', async () => {
      renderDetail(MANAGE, org(), []);
      const dialog = await openEdit('bea@acme.test');
      expect(field(dialog, 'organizations.detail.lastName')).not.toHaveAttribute('readonly');
      fireEvent.change(field(dialog, 'organizations.detail.lastName'), { target: { value: 'Smith' } });
      fireEvent.click(within(dialog).getByRole('button', { name: core('organizations.detail.save') }));
      await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    });
  });

  it('keeps the add dialog clean under axe on both ways', async () => {
    renderDetail();
    const dialog = await openAdd();
    await expectNoAxeViolations(document.body);
    fireEvent.click(within(dialog).getByRole('radio', { name: own('members.add.create') }));
    await expectNoAxeViolations(document.body);
  });
});
