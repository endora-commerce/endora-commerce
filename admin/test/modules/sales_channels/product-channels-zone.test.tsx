import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { ApiError, INERT_SAVE_SESSION } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `sales_channels` contributes the product editor's Channels tab body (feature
 * 091, P7a; FR-007).
 *
 * ## The defect this replaces
 *
 * `catalog`'s `ProductEditor.tsx` imported `EntityChannelMembership` out of
 * `admin/src/modules/sales_channels/components/` and mounted it as the whole
 * body of a tab whose button it also showed unconditionally — the third admin
 * key in `backend/scripts/ledgers/cross-module-imports/catalog.ts`. The host
 * keeps the tab and its label (its own vocabulary, Z14) and renders the body as
 * `product.editor.channels`; whether the button appears is
 * `useAdminZone(...).length` (Z15), so `catalog` no longer knows which module
 * fills it.
 *
 * ## Three cases, not four
 *
 * `sales_channels` declares `activation.nonDeactivatable`, so it has no off
 * state to drive (`plan.md` Ruling 2). The lock is read from the manifest; the
 * permission axis takes the other three.
 */

const getSpy = vi.fn();
const deleteSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const salesChannels = await import('@endora-commerce/mod-sales-channels/admin');
const { manifest } = await import('@endora-commerce/mod-sales-channels');

const PRODUCT_ID = '11111111-1111-4111-8111-111111111101';

const REGISTRY = [{ moduleId: 'sales_channels', contributions: salesChannels.contributions }];

const BUNDLE = passthroughBundle('sales_channels', [
  'membership.title',
  'membership.loading',
  'membership.empty',
  'membership.error.load',
  'membership.error.onlyDefault',
  'membership.rebindConfirm',
  'membership.action.rebind',
  'membership.action.add',
  'membership.action.remove',
  'membership.action.pickChannel',
  'membership.defaultSuffix',
  'badge.systemDefault',
  'status.inactive',
]);
// Interpolated, so a test can tell which channel a Remove names.
BUNDLE['sales_channels']!['membership.action.removeFrom'] = 'remove from {code}';

function renderZone(options: { readonly permissions?: readonly string[] }): HTMLElement {
  const { container } = renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/catalog/products/x']}>
        <AdminZone name="product.editor.channels" props={{ productId: PRODUCT_ID, saveSession: INERT_SAVE_SESSION }} />
      </MemoryRouter>,
      {
        session: adminSession({
          permissions: [...(options.permissions ?? ['sales_channels:read'])],
        }),
        presence: modulePresence({ present: ['sales_channels'] }),
        contributions: REGISTRY,
      },
    ),
    BUNDLE,
  );
  return container;
}

describe('sales_channels contributes the product editor channels zone', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSpy.mockImplementation(async (url: string) => {
      if (url.includes('/by-entity/')) {
        return { entityType: 'product', entityId: PRODUCT_ID, channels: [] };
      }
      if (url.includes('/sales-channels')) return { items: [], page: 1, pageSize: 20, total: 0 };
      throw new Error(`unexpected url ${url}`);
    });
  });

  it('declares this member, with no match and the read code its routes enforce', () => {
    // One host, one mount: `match` narrows the mounts of one place (Z13) and
    // has nothing to narrow here. Asserted absent so a later author cannot add
    // one quietly.
    const zone = (salesChannels.contributions.zones ?? []).find(
      (candidate) => candidate.zone === 'product.editor.channels',
    );
    expect(zone).toBeDefined();
    expect(zone!.match).toBeUndefined();
    expect(zone!.requiredPermission).toBe('sales_channels:read');
    expect(typeof zone!.component).toBe('function');
  });

  it('declares exactly these two members', () => {
    // The set lives here since feature 154 withdrew the organization detail's
    // contribution (P7b's): `organizations` edits an Organization's channels in
    // a panel of its own, and two editors of one assignment on one page would
    // disagree about who may change it. Asserted as an equality so that it
    // cannot quietly come back. Issue #2680 added the category editor's
    // membership, driven by `category-channels-zone.test.tsx`; part 3b moved it after the
    // editor's Save row, to `category.editor.immediate`.
    expect((salesChannels.contributions.zones ?? []).map((zone) => zone.zone)).toEqual([
      'product.editor.channels',
      'category.editor.immediate',
    ]);
  });

  it('leaves no second copy of its components under admin/src', async () => {
    // Held by `organization-channels-zone.test.tsx` until feature 154 deleted
    // it with the contribution: "no second copy of this component exists under
    // `admin/src`" is the claim the duplication P7a opened made worth checking,
    // and it outlives both the duplication and that file.
    const { existsSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    for (const component of ['EntityChannelMembership', 'DefaultChannelBadge']) {
      expect(
        existsSync(
          resolve(
            process.cwd(),
            `../packages/admin-shell/src/modules/sales_channels/components/${component}.tsx`,
          ),
        ),
        component,
      ).toBe(false);
    }
  });

  it('renders the membership panel for the product it is mounted on', async () => {
    const container = renderZone({});
    await waitFor(() => expect(container.textContent).toContain('membership.title'));
    // The title is in the commit that mounts the panel, and the panel starts its
    // read from that commit's effect: wait for it (issue #418).
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(
        `/api/v1/admin/sales-channels/by-entity/product/${PRODUCT_ID}`,
      ),
    );
  });

  describe('removing the only channel', () => {
    function onlyIn(systemDefault: boolean): void {
      const channel = { id: 'c1', code: 'retail', name: { 'en-US': 'Retail' }, active: true, systemDefault };
      getSpy.mockImplementation(async (url: string) =>
        url.includes('/by-entity/')
          ? { entityType: 'product', entityId: PRODUCT_ID, channels: [channel] }
          : { items: [channel], page: 1, pageSize: 20, total: 1 },
      );
      deleteSpy.mockRejectedValue(
        new ApiError(422, { error: { code: 'ENTITY_WOULD_HAVE_ZERO_CHANNELS', message: 'One is required.' } } as never),
      );
    }

    it('says to add another first when it is the system default, and offers no move to itself', async () => {
      onlyIn(true);
      renderZone({ permissions: ['sales_channels:read', 'sales_channels:write', 'catalog:write'] });
      fireEvent.click(await screen.findByRole('button', { name: 'remove from retail' }));
      expect(await screen.findByText('membership.error.onlyDefault')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(deleteSpy).toHaveBeenCalledTimes(1);
    });

    it('still offers the move to the system default from another channel', async () => {
      onlyIn(false);
      renderZone({ permissions: ['sales_channels:read', 'sales_channels:write', 'catalog:write'] });
      fireEvent.click(await screen.findByRole('button', { name: 'remove from retail' }));
      expect(await screen.findByText('membership.rebindConfirm')).toBeInTheDocument();
    });
  });

  it('renders nothing without sales_channels:read, and fetches no chunk', async () => {
    const container = renderZone({ permissions: ['catalog:write'] });
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('restores the zone when the permission comes back', async () => {
    const container = renderZone({ permissions: ['sales_channels:read'] });
    await waitFor(() => expect(container.textContent).toContain('membership.title'));
  });

  it('renders as a section of the editor card, its channels as divided rows (issue #1488, CAT-06)', async () => {
    getSpy.mockImplementation(async (url: string) => {
      if (url.includes('/by-entity/')) {
        return {
          entityType: 'product',
          entityId: PRODUCT_ID,
          channels: [
            { id: 'c1', code: 'retail', name: { 'en-US': 'Retail' }, active: true, systemDefault: true },
            { id: 'c2', code: 'b2b', name: { 'en-US': 'B2B' }, active: true, systemDefault: false },
          ],
        };
      }
      return { items: [], page: 1, pageSize: 20, total: 0 };
    });
    const container = renderZone({});
    await waitFor(() => expect(container.textContent).toContain('retail'));
    // The tab body sits inside the product editor's one card: a card there is a card in a card.
    expect(container.querySelector('[data-slot="card"]')).toBeNull();
    const section = container.querySelector('section[data-slot="editor-section"]')!;
    expect(section.querySelector('h2')).toHaveTextContent('membership.title');
    const rows = [...section.querySelectorAll('li')];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.className.split(/\s+/)).not.toContain('border');
    expect(rows[0]!.parentElement!.className.split(/\s+/)).toContain('divide-y');
  });

  /**
   * Issue #1644 — the tab is read-only without `catalog:write`, as every other product-editor
   * tab is: the rows, and none of the controls the server would refuse. The membership routes
   * themselves are gated on `sales_channels:write`, so the controls need that code too.
   */
  describe('read-only without the write permissions (issue #1644)', () => {
    const TWO_CHANNELS = async (url: string): Promise<unknown> => {
      if (url.includes('/by-entity/')) {
        return {
          entityType: 'product',
          entityId: PRODUCT_ID,
          channels: [
            { id: 'c1', code: 'retail', name: { 'en-US': 'Retail' }, active: true, systemDefault: true },
            { id: 'c2', code: 'b2b', name: { 'en-US': 'B2B' }, active: true, systemDefault: false },
          ],
        };
      }
      return {
        items: [{ id: 'c3', code: 'export', name: { 'en-US': 'Export' }, active: true, systemDefault: false }],
        page: 1,
        pageSize: 20,
        total: 1,
      };
    };

    function expectReadOnly(container: HTMLElement): void {
      expect(container.querySelectorAll('li')).toHaveLength(2);
      expect(container.querySelector('button')).toBeNull();
      expect(container.querySelector('select')).toBeNull();
      expect(container.textContent).not.toContain('saveSession.immediateBadge');
    }

    it.each([
      ['without catalog:write', ['sales_channels:read', 'sales_channels:write']],
      ['without sales_channels:write', ['sales_channels:read', 'catalog:write']],
    ])('shows the channel rows and no write control %s', async (_label, permissions) => {
      getSpy.mockImplementation(TWO_CHANNELS);
      const container = renderZone({ permissions });
      await waitFor(() => expect(container.textContent).toContain('b2b'));
      expectReadOnly(container);
    });

    it('offers the picker, Add, Remove and the immediate badge with both', async () => {
      getSpy.mockImplementation(TWO_CHANNELS);
      const container = renderZone({ permissions: ['sales_channels:read', 'sales_channels:write', 'catalog:write'] });
      await waitFor(() => expect(container.textContent).toContain('b2b'));
      expect(container.querySelector('select')).not.toBeNull();
      expect([...container.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
        'membership.action.remove',
        'membership.action.remove',
        'membership.action.add',
      ]);
      // Issue #1441 (DS-07): Add is an in-editor action, so it is outline, not a filled primary.
      const add = [...container.querySelectorAll('button')].at(-1)!;
      expect(add.className.split(/\s+/)).not.toContain('bg-primary');
      expect(add.className.split(/\s+/)).toContain('border-input');
      expect(container.textContent).toContain('saveSession.immediateBadge');
    });

    it('names each Remove by its channel (issue #2680)', async () => {
      getSpy.mockImplementation(TWO_CHANNELS);
      const container = renderZone({ permissions: ['sales_channels:read', 'sales_channels:write', 'catalog:write'] });
      await waitFor(() => expect(container.textContent).toContain('b2b'));
      const removes = [...container.querySelectorAll('li button')];
      expect(removes.map((button) => button.getAttribute('aria-label'))).toEqual([
        'remove from retail',
        'remove from b2b',
      ]);
    });

    it('puts the immediate badge beside the heading, not inside it (review of PR #2905)', async () => {
      getSpy.mockImplementation(TWO_CHANNELS);
      const container = renderZone({ permissions: ['sales_channels:read', 'sales_channels:write', 'catalog:write'] });
      await waitFor(() => expect(container.textContent).toContain('b2b'));
      const heading = container.querySelector('section[data-slot="editor-section"] h2')!;
      expect(heading.textContent).toBe('membership.title');
      expect(heading.parentElement!.textContent).toContain('saveSession.immediateBadge');
    });

    it('lays the picker and Add out in a row that shrinks the picker, not the button, at 768 px', async () => {
      getSpy.mockImplementation(TWO_CHANNELS);
      const container = renderZone({ permissions: ['sales_channels:read', 'sales_channels:write', 'catalog:write'] });
      const select = await waitFor(() => {
        const found = container.querySelector('select');
        expect(found).not.toBeNull();
        return found as HTMLSelectElement;
      });
      const row = select.parentElement!.className.split(/\s+/);
      expect(row).toContain('flex');
      expect(row.some((name) => name.startsWith('grid'))).toBe(false);
      expect(select.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex-1', 'min-w-0']));
      const add = [...container.querySelectorAll('button')].at(-1)!;
      expect(add.className.split(/\s+/)).toContain('shrink-0');
    });
  });

  it('has no off state to drive, and says so from its own manifest', () => {
    expect(manifest.activation).toEqual(expect.objectContaining({ nonDeactivatable: true }));
  });
});
