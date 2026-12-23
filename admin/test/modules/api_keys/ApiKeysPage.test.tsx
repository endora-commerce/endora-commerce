import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import { adminSession, withSession } from '../../helpers/render-with-session';

/**
 * Feature 062 (T031) — Admin API-keys page: typed scope catalog, distributor
 * binding section, expiry, and the binding/expiry list columns. Since issue
 * #1551 (UX audit SHELL-15) the binding is a choice of key kind — *Platform* or
 * *Organization* — and each kind offers only the scopes it may hold, so the
 * B1, B2 and all-or-none rules have no error path left on the form.
 *
 * The empty i18n bundle makes `t()` resolve to the `core.<key>` placeholder,
 * so assertions query by key rather than locale copy. Pickers and the API
 * client are mocked; the tests drive the form exactly like an operator would
 * and assert the B1–B5 inline validation mirrors plus the create payload.
 *
 * **Two seams moved with the screen** (feature 091, Phase 4, the plan's batch
 * 6). The component is `@endora-commerce/mod-api-keys`' now, so it is reached
 * through the **contribution** — the published seam an operator's browser also
 * takes — rather than through a path into `admin/src` that no longer exists; a
 * relative reach into the package's `src/` would evaluate its source beside its
 * `dist`, which is D-149's duplication and is silent in a frontend. And the
 * three pickers plus `apiClient` are the kit's, so the mocks key on
 * `@endora-commerce/admin-kit/{lib,components}` instead of on `@/`. `lib` is
 * spread over `vi.importActual` because the screen also takes `formatDateTime`
 * from it, and a bare factory would delete every binding it does not name.
 *
 * **The form is its own route since issue #1501** (UX audit SHELL-14): the list
 * at `/api-keys` draws no form above the rows — *New API key* in its header
 * links to `/api-keys/new`, the module's second route, which holds the form
 * and, once the key exists, the one-time token. Revoking is in the row's
 * overflow menu, confirmed.
 *
 * **Both screens read the session since `specs/202-product-visibility-rules/` T130** — a restricted
 * administrator is not offered the create (`ApiKeysPage.product-visibility.test.tsx`) — so they
 * mount under the real `AuthProvider`, over an unrestricted session holding the module's gate.
 */

installOffsetParentShim();

const getSpy = vi.fn();
const postSpy = vi.fn();
const deleteSpy = vi.fn();

const customerPickerProps = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    ApiError: class MockApiError extends Error {
      envelope = { error: { message: 'mock' } };
    },
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<
    typeof import('@endora-commerce/admin-kit/components')
  >('@endora-commerce/admin-kit/components');
  return {
    ...actual,
    OrganizationPicker: (props: {
      value: string | null;
      onChange: (id: string | null) => void;
    }) => (
      <input
        aria-label="mock-org-picker"
        value={props.value ?? ''}
        onChange={(e): void => props.onChange(e.target.value === '' ? null : e.target.value)}
      />
    ),
    SalesChannelPicker: (props: {
      value: string | null;
      onChange: (id: string | null) => void;
    }) => (
      <input
        aria-label="mock-channel-picker"
        value={props.value ?? ''}
        onChange={(e): void => props.onChange(e.target.value === '' ? null : e.target.value)}
      />
    ),
    CustomerPicker: (props: {
      value: string | null;
      onChange: (id: string | null) => void;
      organizationId?: string;
      disabled?: boolean;
    }) => {
      customerPickerProps(props);
      return (
        <input
          aria-label="mock-customer-picker"
          disabled={props.disabled ?? false}
          value={props.value ?? ''}
          onChange={(e): void => props.onChange(e.target.value === '' ? null : e.target.value)}
        />
      );
    },
  };
});

/**
 * The screen, taken from the module's own contribution — the route declaration
 * is what the admin renders, so loading its factory is the same code path an
 * operator's browser takes.
 */
const { contributions } = await import('@endora-commerce/mod-api-keys/admin');
const ApiKeysPage = (await contributions.routes![0]!.component())
  .default as () => ReactNode;
const ApiKeyCreatePage = (await contributions.routes![1]!.component())
  .default as () => ReactNode;

/** The two routes as the admin mounts them, starting at `path`. */
function renderAt(path: '/api-keys' | '/api-keys/new'): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/api-keys" element={<ApiKeysPage />} />
          <Route path="/api-keys/new" element={<ApiKeyCreatePage />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['integrations:manage'] }) },
    ),
    {},
  );
}

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';

function boundKey(): Record<string, unknown> {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Distributor ACME',
    lastFour: 'ab12',
    scopes: ['catalog:read', 'orders:write'],
    status: 'active',
    lastUsedAt: null,
    revokedAt: null,
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    organizationId: ORG_ID,
    salesChannelId: CHANNEL_ID,
    customerAccountId: ACCOUNT_ID,
    expiresAt: '2027-01-01T00:00:00.000Z',
  };
}

function unboundKey(): Record<string, unknown> {
  return {
    ...boundKey(),
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    name: 'PIM sync',
    scopes: ['catalog:write'],
    organizationId: null,
    salesChannelId: null,
    customerAccountId: null,
    expiresAt: null,
  };
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  deleteSpy.mockReset();
  customerPickerProps.mockClear();
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/api-keys') return Promise.resolve({ data: [] });
    if (path.startsWith('/api/v1/admin/organizations/')) {
      return Promise.resolve({ data: { name: 'ACME Sp. z o.o.' } });
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

/** The scopes the form currently offers, in the order it offers them. */
function offeredScopes(): string[] {
  return Array.from(document.querySelectorAll('form code')).map((node) => node.textContent ?? '');
}

describe('ApiKeysPage — the key kind is a choice, not a paragraph (issue #1551, SHELL-15)', () => {
  it('starts on a platform key, offering only the scopes a platform key may hold', async () => {
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');

    expect(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.platform\.label/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.organization\.label/ })).not.toBeChecked();
    expect(offeredScopes()).toEqual(['catalog:read', 'catalog:write', 'inventory:write', 'platform.api_description.read']);
    expect(screen.queryByText('integrations:manage')).not.toBeInTheDocument();
    // No binding pickers on a platform key, and no prose explaining the model.
    expect(screen.queryByLabelText('mock-org-picker')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('mock-customer-picker')).not.toBeInTheDocument();
    expect(screen.queryByText('core.apiKeys.create.modesHelp')).not.toBeInTheDocument();
    expect(screen.queryByText('core.apiKeys.create.bindingHelp')).not.toBeInTheDocument();
  });

  it('an organization key shows the binding trio and offers the order scopes instead of catalog:write', async () => {
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');

    await user.click(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.organization\.label/ }));

    expect(offeredScopes()).toEqual([
      'catalog:read',
      'orders:read',
      'orders:write',
      'platform.api_description.read',
    ]);
    expect(screen.getByLabelText('mock-org-picker')).toBeInTheDocument();
    expect(screen.getByLabelText('mock-channel-picker')).toBeInTheDocument();
    expect(screen.getByLabelText('mock-customer-picker')).toBeDisabled();
  });

  it('switching the kind drops a selected scope the new kind cannot hold', async () => {
    postSpy.mockResolvedValue({ data: { apiKey: unboundKey(), bearerToken: 'sk_live_unbound' } });
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');

    await user.type(screen.getByLabelText(/core\.apiKeys\.create\.nameLabel/), 'PIM sync');
    await user.click(screen.getByRole('checkbox', { name: 'catalog:write' }));
    await user.click(screen.getByRole('checkbox', { name: 'catalog:read' }));
    await user.click(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.organization\.label/ }));
    await user.click(screen.getByRole('checkbox', { name: 'orders:read' }));
    await user.click(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.platform\.label/ }));

    expect(screen.getByRole('checkbox', { name: 'catalog:read' })).toBeChecked();
    // catalog:write was dropped on the way through the organization kind.
    expect(screen.getByRole('checkbox', { name: 'catalog:write' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'core.apiKeys.create.submit' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const [, body] = postSpy.mock.calls[0] as [string, Record<string, unknown>];
    expect(body).toEqual({ name: 'PIM sync', scopes: ['catalog:read'] });
  });

  it('an organization key cannot be created until organization, channel and service account are chosen — without an error restating the rule', async () => {
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');

    await user.type(screen.getByLabelText(/core\.apiKeys\.create\.nameLabel/), 'Distributor');
    await user.click(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.organization\.label/ }));
    await user.click(screen.getByRole('checkbox', { name: 'orders:write' }));
    await user.type(screen.getByLabelText('mock-org-picker'), ORG_ID);

    const submit = screen.getByRole('button', { name: 'core.apiKeys.create.submit' });
    expect(submit).toBeDisabled();
    for (const key of ['bindingIncomplete', 'bindingRequiredForOrders', 'catalogWriteBound']) {
      expect(screen.queryByText(`core.apiKeys.validation.${key}`)).not.toBeInTheDocument();
    }

    await user.type(screen.getByLabelText('mock-channel-picker'), CHANNEL_ID);
    await user.type(screen.getByLabelText('mock-customer-picker'), ACCOUNT_ID);
    expect(submit).toBeEnabled();
  });

  it('a new organization clears the chosen service account (B3 by construction)', async () => {
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');
    await user.click(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.organization\.label/ }));
    await user.type(screen.getByLabelText('mock-org-picker'), ORG_ID);
    await user.type(screen.getByLabelText('mock-customer-picker'), ACCOUNT_ID);
    await user.type(screen.getByLabelText('mock-org-picker'), '2');
    expect(screen.getByLabelText('mock-customer-picker')).toHaveValue('');
  });

  it('B5: a past expiry is refused on the field itself', async () => {
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');

    await user.type(screen.getByLabelText(/core\.apiKeys\.create\.nameLabel/), 'Expired');
    await user.click(screen.getByRole('checkbox', { name: 'catalog:read' }));
    const expiry = screen.getByLabelText('core.apiKeys.create.expiresLabel');
    expect(expiry).toHaveAccessibleDescription('core.apiKeys.create.expires.hint');
    await user.type(expiry, '2020-01-01T00:00');

    expect(expiry).toHaveAttribute('aria-invalid', 'true');
    expect(expiry).toHaveAccessibleDescription(/core\.apiKeys\.validation\.expiryFuture/);
    expect(screen.getByRole('button', { name: 'core.apiKeys.create.submit' })).toBeDisabled();
  });
});

describe('ApiKeysPage — create payload + service-account org filter (B3)', () => {
  it('filters the customer picker by the chosen organization and posts binding + expiry', async () => {
    postSpy.mockResolvedValue({
      data: { apiKey: boundKey(), bearerToken: 'sk_live_test_token' },
    });
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');

    await user.click(screen.getByRole('radio', { name: /core\.apiKeys\.create\.kind\.organization\.label/ }));
    // Service-account picker is disabled until an organization is chosen.
    expect(screen.getByLabelText('mock-customer-picker')).toBeDisabled();

    await user.type(screen.getByLabelText(/core\.apiKeys\.create\.nameLabel/), 'Distributor ACME');
    await user.click(screen.getByRole('checkbox', { name: 'catalog:read' }));
    await user.click(screen.getByRole('checkbox', { name: 'orders:write' }));
    await user.type(screen.getByLabelText('mock-org-picker'), ORG_ID);

    // B3 by construction: the picker only searches within the bound org.
    await waitFor(() => {
      expect(customerPickerProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ organizationId: ORG_ID, disabled: false }),
      );
    });

    await user.type(screen.getByLabelText('mock-channel-picker'), CHANNEL_ID);
    await user.type(screen.getByLabelText('mock-customer-picker'), ACCOUNT_ID);
    await user.type(screen.getByLabelText('core.apiKeys.create.expiresLabel'), '2030-06-15T12:00');

    await user.click(screen.getByRole('button', { name: 'core.apiKeys.create.submit' }));

    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const [path, body] = postSpy.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/api/v1/admin/api-keys');
    expect(body).toEqual({
      name: 'Distributor ACME',
      scopes: ['catalog:read', 'orders:write'],
      binding: {
        organizationId: ORG_ID,
        salesChannelId: CHANNEL_ID,
        customerAccountId: ACCOUNT_ID,
      },
      expiresAt: new Date('2030-06-15T12:00').toISOString(),
    });

    // Token revealed once, on the create page, in place of the form.
    expect(await screen.findByDisplayValue('sk_live_test_token')).toBeInTheDocument();
    expect(screen.queryByLabelText(/core\.apiKeys\.create\.nameLabel/)).not.toBeInTheDocument();

    // Done goes back to the list; the token is not carried there.
    await user.click(screen.getByRole('link', { name: 'core.apiKeys.revealed.confirm' }));
    expect(await screen.findByText('core.apiKeys.page.title')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('sk_live_test_token')).not.toBeInTheDocument();
  });

  it('keeps the form and what was typed when the server refuses', async () => {
    const { ApiError } = await import('@endora-commerce/admin-kit/lib');
    postSpy.mockRejectedValue(new ApiError(403, { error: { code: 'FORBIDDEN', message: 'nope' } }));
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');
    await user.type(screen.getByLabelText(/core\.apiKeys\.create\.nameLabel/), 'PIM sync');
    await user.click(screen.getByRole('checkbox', { name: 'catalog:write' }));
    await user.click(screen.getByRole('button', { name: 'core.apiKeys.create.submit' }));
    // The mock ApiError carries 'mock' as its message.
    expect(await screen.findByText('mock')).toBeInTheDocument();
    expect(screen.getByLabelText(/core\.apiKeys\.create\.nameLabel/)).toHaveValue('PIM sync');
  });

  it('creates a legacy unbound key without binding or expiry fields', async () => {
    postSpy.mockResolvedValue({
      data: { apiKey: unboundKey(), bearerToken: 'sk_live_unbound' },
    });
    const user = userEvent.setup();
    renderAt('/api-keys/new');
    await screen.findByText('core.apiKeys.create.title');

    await user.type(screen.getByLabelText(/core\.apiKeys\.create\.nameLabel/), 'PIM sync');
    await user.click(screen.getByRole('checkbox', { name: 'catalog:write' }));
    await user.click(screen.getByRole('button', { name: 'core.apiKeys.create.submit' }));

    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const [, body] = postSpy.mock.calls[0] as [string, Record<string, unknown>];
    expect(body).toEqual({ name: 'PIM sync', scopes: ['catalog:write'] });
  });
});

describe('ApiKeysPage — binding + expiry list columns', () => {
  it('shows the bound organization and expiry, and marks unbound keys', async () => {
    getSpy.mockImplementation((path: string) => {
      if (path === '/api/v1/admin/api-keys') {
        return Promise.resolve({ data: [boundKey(), unboundKey()] });
      }
      if (path.startsWith('/api/v1/admin/organizations/')) {
        return Promise.resolve({ data: { name: 'ACME Sp. z o.o.' } });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });

    renderAt('/api-keys');

    expect(await screen.findByText('core.apiKeys.column.binding')).toBeInTheDocument();
    expect(screen.getByText('core.apiKeys.column.expires')).toBeInTheDocument();
    // Bound row: best-effort org-name resolution.
    expect(await screen.findByText('ACME Sp. z o.o.')).toBeInTheDocument();
    // Unbound row: explicit unbound marker.
    expect(screen.getByText('core.apiKeys.binding.unbound')).toBeInTheDocument();
  });
});

describe('ApiKeysPage — the list comes first (issue #1501, SHELL-14)', () => {
  it('draws no create form, and links its header action to the create route', async () => {
    renderAt('/api-keys');
    const create = await screen.findByRole('link', { name: 'core.apiKeys.create.action' });
    expect(create).toHaveAttribute('href', '/api-keys/new');
    expect(screen.queryByLabelText(/core\.apiKeys\.create\.nameLabel/)).not.toBeInTheDocument();
  });

  it('revokes a key from the row menu only after the confirmation', async () => {
    getSpy.mockImplementation((path: string) => {
      if (path === '/api/v1/admin/api-keys') return Promise.resolve({ data: [unboundKey()] });
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    deleteSpy.mockResolvedValue(undefined);
    renderAt('/api-keys');
    await screen.findByText('PIM sync');
    expect(screen.queryByRole('button', { name: 'core.apiKeys.action.revoke' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'core.apiKeys.rowActions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'core.apiKeys.action.revoke' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('core.apiKeys.action.revokeConfirm');
    expect(deleteSpy).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'core.apiKeys.action.revoke' }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('/api/v1/admin/api-keys/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'));
  });

  it('offers the first key from the empty state', async () => {
    renderAt('/api-keys');
    expect(await screen.findByText('core.apiKeys.empty')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'core.apiKeys.create.action' })).toHaveLength(2);
  });
});
