// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #3855 — the quick order finds a variant by its SKU and adds it from the results, and names a variant by
 * what it is chosen by, in the results and in the preview.
 */
const state = vi.hoisted(() => ({
  preview: null as unknown,
  written: null as { recognized: Array<Record<string, unknown>> } | null,
}));

vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      organizationRole: { id: 'role-admin', kind: 'administrator', name: 'Administrator' },
      permissions: ['carts.create', 'quote_requests.create'],
    },
    organization: null,
    impersonation: null,
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale: 'en-US', ctx: { locale: 'en-US' } }) }));
vi.mock('../../lib/i18n/navigation', () => ({ localeRedirect: async (to: string) => to }));
vi.mock('../../lib/api/rfq', () => ({ getRfqById: async () => null }));

const TEE = '00000000-0000-4000-8000-000000000101';
const BLUE = '00000000-0000-4000-8000-000000000201';
const PLAIN = '00000000-0000-4000-8000-000000000202';

vi.mock('../../lib/api/quick-order', () => ({
  searchProducts: async () => [
    {
      productId: TEE,
      sku: 'TEE',
      name: 'T-shirt',
      slug: 't-shirt',
      variantRequired: true,
      variants: [
        { variantId: BLUE, sku: 'TEE-BLUE-M', label: 'Colour: Blue · Size: M' },
        { variantId: PLAIN, sku: 'TEE-PLAIN', label: 'TEE-PLAIN' },
      ],
    },
  ],
  buildQuickOrder: async () => ({}),
  importQuickOrderCsv: async () => ({}),
  importQuickOrderFile: async () => ({}),
}));
vi.mock('../../lib/api/quick-order-preview', () => ({
  readQuickOrderPreview: async () => structuredClone(state.preview),
  writeQuickOrderPreview: async (_session: string, preview: typeof state.written) => {
    state.written = preview;
    return true;
  },
  clearQuickOrderPreview: async () => undefined,
}));

const { default: QuickOrderPage } = await import('../../app/(account)/quick-order/page');

/** The page's element tree: the forms' actions are functions in it, which the markup does not hold. */
async function page(searchParams: Record<string, string>): Promise<{ html: HTMLElement; tree: ReactNode }> {
  const tree = (await QuickOrderPage({ searchParams: Promise.resolve(searchParams) })) as ReactNode;
  const html = document.createElement('main');
  html.innerHTML = renderToString(<>{tree}</>);
  return { html, tree };
}

/** Runs the *Add* of the result row `add-<id>` with what its form holds. */
async function add(id: string, quantity: string): Promise<void> {
  const { html, tree } = await page({ q: 'tee-' });
  const form = html.querySelector<HTMLFormElement>(`form#${CSS.escape(`add-${id}`)}`)!;
  form.querySelector<HTMLInputElement>('input[name="quantity"]')!.value = quantity;
  const action = addActionOf(tree, id);
  await action(new FormData(form));
}

function addActionOf(node: unknown, id: string): (data: FormData) => Promise<void> {
  const found = find(node, id);
  if (!found) throw new Error(`no form add-${id}`);
  return found;
}

function find(node: unknown, id: string): ((data: FormData) => Promise<void>) | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, id);
      if (hit) return hit;
    }
    return null;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return null;
  const element = node as { type: unknown; props: Record<string, unknown> };
  if (element.type === 'form' && element.props['id'] === `add-${id}`) return element.props['action'] as never;
  if (typeof element.type === 'function' && (element.props['variantId'] ?? element.props['productId']) === id) {
    return find((element.type as (props: unknown) => unknown)(element.props), id);
  }
  return find(element.props['children'], id);
}

const line = (over: object) => ({ line: 1, sku: 'TEE-BLUE-M', productId: TEE, variantId: BLUE, resolvedVariantSku: 'TEE-BLUE-M', quantity: 2, ...over });
const previewOf = (...recognized: object[]) => ({
  recognized,
  rejected: [],
  summary: { recognizedCount: recognized.length, rejectedCount: 0, mergedCount: 0, truncated: false },
});

beforeEach(() => {
  state.preview = null;
  state.written = null;
});

describe('quick order: a variant found by its SKU', () => {
  it('stands under its product with its SKU, its name and an Add of its own', async () => {
    const { html } = await page({ q: 'tee-' });
    const rows = [...html.querySelectorAll('tbody tr')].map((row) => row.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Choose');
    expect(rows[1]).toContain('TEE-BLUE-M');
    expect(rows[1]).toContain('T-shirtColour: Blue · Size: M');
    expect(html.querySelector(`form#add-${CSS.escape(BLUE)} input[name="quantity"]`)?.getAttribute('aria-label')).toContain('TEE-BLUE-M');
    // Nothing names it but its SKU, said once.
    expect(rows[2]!.split('TEE-PLAIN')).toHaveLength(2);
  });

  it('is added to the list as that variant', async () => {
    await add(BLUE, '3');
    expect(state.written!.recognized).toEqual([line({ quantity: 3 })]);
  });

  it('adds to its own line, not to another variant’s', async () => {
    state.preview = previewOf(line({}), line({ line: 2, sku: 'TEE-PLAIN', variantId: PLAIN, resolvedVariantSku: 'TEE-PLAIN' }));
    await add(PLAIN, '5');
    expect(state.written!.recognized.map((row) => row['quantity'])).toEqual([2, 7]);
  });
});

describe('quick order: the preview names a variant', () => {
  const cell = async (over: object) => {
    state.preview = previewOf(line(over));
    return (await page({})).html.querySelector('tbody tr td:nth-child(3)')!.textContent;
  };

  it('by what it is chosen by', async () => {
    expect(await cell({ variantLabel: 'Colour: Blue · Size: M' })).toBe('Colour: Blue · Size: M');
  });

  it('with its SKU where the line’s own SKU is another', async () => {
    expect(await cell({ sku: 'TEE', variantLabel: 'Colour: Blue · Size: M' })).toBe('Colour: Blue · Size: MTEE-BLUE-M');
  });

  it('by its SKU while it has no name', async () => {
    expect(await cell({})).toBe('TEE-BLUE-M');
  });
});
