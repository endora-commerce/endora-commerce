import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { CartApprovalLimit } from '@endora-commerce/contracts';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { SaveSessionProvider, useSaveSession, type SaveSessionValue } from '@endora-commerce/admin-kit/lib';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/225-cart-approval-limit/` FR-002 — the approval limit on the organization
 * screen: a part of the page's one Save, shown to holders of
 * `carts:approval_limit:write` only.
 */
const ORG_ID = '00000000-0000-4000-8000-0000000000a1';
const ROUTE = `/api/v1/admin/organizations/${ORG_ID}/cart-approval-limit`;
const getSpy = vi.fn();
const putSpy = vi.fn();
let stored: CartApprovalLimit | null = null;

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: (...args: unknown[]) => putSpy(...args), patch: vi.fn(), delete: vi.fn() },
}));

const carts = await import('@endora-commerce/mod-carts/admin');
const OWN = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/carts/i18n/en.json'), 'utf8')) as Record<string, string>;

let session: SaveSessionValue | null = null;

function Host(): ReactElement {
  const live = useSaveSession();
  session = live;
  return <AdminZone name="organization.detail.after" props={{ organizationId: ORG_ID, saveSession: live.handle }} />;
}

function renderOrganization(permissions: readonly string[] = ['customers:read', 'carts:approval_limit:write']): void {
  render(
    <TranslationProvider language="en" initialBundle={{ carts: OWN }}>
      {withSession(
        <MemoryRouter>
          <SaveSessionProvider resetKey={ORG_ID} hostModule="organizations">
            <Host />
          </SaveSessionProvider>
        </MemoryRouter>,
        {
          session: adminSession({ permissions: [...permissions] }),
          presence: modulePresence({ present: ['carts'] }),
          contributions: [{ moduleId: 'carts', contributions: carts.contributions }],
        },
      )}
    </TranslationProvider>,
  );
}

async function fields(): Promise<{ amount: HTMLInputElement; currency: HTMLSelectElement }> {
  const amount = (await screen.findByLabelText('Net amount')) as HTMLInputElement;
  await waitFor(() => expect(amount.disabled).toBe(false));
  await screen.findByRole('option', { name: /EUR/ });
  return { amount, currency: screen.getByLabelText('Currency') as HTMLSelectElement };
}

async function save(): Promise<string> {
  let result = '';
  await act(async () => {
    result = (await session!.run(null)).result;
  });
  return result;
}

// The zone loads its panel on the first render. Loaded here, once, no test's first query waits for it.
beforeAll(async () => {
  await Promise.all((carts.contributions.zones ?? []).map(({ component }) => component()));
});

beforeEach(() => {
  session = null;
  stored = null;
  getSpy.mockReset().mockImplementation(async (url: string) =>
    url === ROUTE
      ? { data: { limit: stored, updatedAt: null } }
      : { data: ['PLN', 'EUR'].map((code) => ({ code, label: code, isActive: true })), meta: {} },
  );
  putSpy.mockReset().mockImplementation(async (_url: string, body: { limit: CartApprovalLimit | null }) => ({
    data: { limit: body.limit, updatedAt: '2026-12-28T10:00:00.000Z' },
  }));
});

describe('the cart approval limit on the organization screen', () => {
  it('is staged, and written by the page’s Save', async () => {
    renderOrganization();
    const { amount, currency } = await fields();
    fireEvent.change(amount, { target: { value: '1 500,5' } });
    fireEvent.change(currency, { target: { value: 'EUR' } });
    expect(putSpy).not.toHaveBeenCalled();
    expect(session?.dirtyParticipants().map((part) => [part.id, part.label])).toEqual([
      ['carts:cart-approval-limit', 'Cart approval limit'],
    ]);
    expect(await save()).toBe('saved');
    expect(putSpy).toHaveBeenCalledExactlyOnceWith(ROUTE, { limit: { amount: 1500.5, currency: 'EUR' } });
    expect(amount.value).toBe('1500.50');
    expect(session?.dirtyCount).toBe(0);
  });

  it('is removed by an emptied amount', async () => {
    stored = { amount: 200, currency: 'PLN' };
    renderOrganization();
    const { amount, currency } = await fields();
    expect([amount.value, currency.value]).toEqual(['200.00', 'PLN']);
    fireEvent.change(amount, { target: { value: '' } });
    expect(await save()).toBe('saved');
    expect(putSpy).toHaveBeenCalledExactlyOnceWith(ROUTE, { limit: null });
  });

  it.each([
    ['0', 'PLN', 'Enter an amount above zero with at most two decimal places.'],
    ['10,005', 'PLN', 'Enter an amount above zero with at most two decimal places.'],
    ['10', '', 'Choose a currency.'],
  ])('refuses %j in %j beside the field, and sends nothing', async (value, code, message) => {
    renderOrganization();
    const { amount, currency } = await fields();
    fireEvent.change(amount, { target: { value } });
    fireEvent.change(currency, { target: { value: code } });
    expect(await save()).not.toBe('saved');
    expect(putSpy).not.toHaveBeenCalled();
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
  });

  it('is not shown without its permission', async () => {
    renderOrganization(['customers:read', 'carts:read']);
    await act(async () => undefined);
    expect(screen.queryByText('Cart approval limit')).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
  });
});
