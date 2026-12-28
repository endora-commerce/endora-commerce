import { afterEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, type ReactElement } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #2961 — opening the page content of a category or a product and touching nothing leaves it
 * unchanged. Both hosts mark the page as changed on the first report of the content canvas, so the
 * **real** canvas must report nothing while it mounts: not on an empty document, nor on a stored
 * one that lacks a default a newer builder adds. An edit is reported, those that select no block
 * included.
 */

const { apiClient } = vi.hoisted(() => ({ apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient };
});

const { selectOutlineItem, serveShippedBundles, shippedBundles, stubEditorApi } = await import('./page-builder-editor-harness');
const { CategoryContentEditor } = await import('../../../../packages/modules/cms/src/admin/zones/CategoryContentEditor');
const { ProductContentEditor } = await import('../../../../packages/modules/cms/src/admin/zones/ProductContentEditor');

type Report = (data: unknown) => void;
const HOSTS: Record<string, (data: unknown, onChange: Report) => ReactElement> = {
  category: (data, onChange) => <CategoryContentEditor categoryId="c1" language="en-US" data={data} onChange={onChange} />,
  product: (data, onChange) => (
    <ProductContentEditor productId="p1" attributeKey="description" language="en-US" data={data} onChange={onChange} />
  ),
};

const SPARSE = { root: {}, content: [{ type: 'cms.Heading', props: { id: 'h1', text: 'Bosch' } }, { type: 'cms.Section', props: { id: 's1' } }] };

describe.each(Object.keys(HOSTS))('the %s content canvas reports nothing until it is touched (#2961)', (host) => {
  afterEach(() => vi.unstubAllGlobals());

  async function mount(data: unknown) {
    serveShippedBundles();
    stubEditorApi(apiClient);
    const onChange = vi.fn();
    const view = render(
      <StrictMode>
        <TranslationProvider language="en" initialBundle={shippedBundles('en')}>
          {withSession(HOSTS[host]!(data, onChange), {
            session: adminSession({ permissions: ['*'] }),
            presence: modulePresence({ present: ['cms', 'catalog', 'blog', 'newsletter'] }),
          })}
        </TranslationProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(view.container.querySelector('[class*="Puck"]')).not.toBeNull(), { timeout: 10_000 });
    // Puck resolves and commits its data after the first paint; give it time to settle.
    await settle(500);
    return { ...view, onChange };
  }
  const settle = (ms: number) =>
    act(async () => {
      await new Promise((done) => setTimeout(done, ms));
    });

  it.each([
    ['no document', null],
    ['a stored document without the newer defaults', SPARSE],
  ])('%s', async (_name, data) => {
    const { onChange } = await mount(data);
    expect(onChange.mock.calls).toEqual([]);
  });

  it('reports an edit of the document\'s own field, with no block selected', async () => {
    const { container, onChange } = await mount(SPARSE);
    const input = await waitFor(() => {
      const found = container.querySelector<HTMLInputElement>('[class*="_PuckFields_"] input[type="text"]');
      if (found === null) throw new Error('the document\'s fields are not shown');
      return found;
    });
    fireEvent.change(input, { target: { value: 'New title' } });
    await settle(500);
    expect(JSON.stringify(onChange.mock.calls.at(-1)?.[0])).toContain('New title');
  });

  it('reports a removed block', async () => {
    const { onChange } = await mount(SPARSE);
    await selectOutlineItem(0);
    fireEvent.keyDown(document, { key: 'Delete', code: 'Delete' });
    fireEvent.keyUp(document, { key: 'Delete', code: 'Delete' });
    await settle(300);
    expect((onChange.mock.calls.at(-1)?.[0] as { content: unknown[] } | undefined)?.content).toHaveLength(1);
  });
});
