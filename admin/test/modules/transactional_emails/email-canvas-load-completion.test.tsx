import { afterEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3034 — the e-mail canvas completes some blocks when it loads (the logo
 * takes the branding's address, a table pads its rows). Nobody edited anything,
 * so the pane reports nothing until it is touched.
 */
const { apiClient } = vi.hoisted(() => ({
  apiClient: { get: vi.fn(async () => ({ data: [], items: [] })), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient };
});

const { EmailEditorPane } = await import('@endora-commerce/page-builder-admin/email');
const { selectOutlineItem } = await import('../cms/page-builder-editor-harness');

const SPARSE = {
  root: { props: {} },
  content: [
    { type: 'transactional_emails.EmailLogo', props: { id: 'logo-1', alt: 'Shop', width: 160, align: 'center' } },
    {
      type: 'transactional_emails.EmailTable',
      props: { id: 'table-1', columns: [{ label: 'A' }, { label: 'B' }], tableRows: [{ cells: ['only one'] }], striped: true },
    },
  ],
};

afterEach(() => cleanup());

const settle = (ms: number) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });

async function mount(withHandler: boolean) {
  const onChange = vi.fn();
  const onLoadNormalized = vi.fn();
  const view = render(
    <StrictMode>
      <TranslationProvider language="en" initialBundle={{}}>
        {withSession(
          <EmailEditorPane
            data={SPARSE as never}
            onChange={onChange}
            {...(withHandler ? { onLoadNormalized } : {})}
            editorKey="t3034"
          />,
          {
            session: adminSession({ permissions: ['*'] }),
            presence: modulePresence({ present: ['transactional_emails', 'newsletter'] }),
          },
        )}
      </TranslationProvider>
    </StrictMode>,
  );
  await waitFor(() => expect(view.container.querySelector('[class*="Puck"]')).not.toBeNull(), { timeout: 10_000 });
  await settle(800);
  return { ...view, onChange, onLoadNormalized };
}

describe('the e-mail canvas and what it completes on load (#3034)', () => {
  it('hands the completed document to onLoadNormalized, and reports no edit', async () => {
    const { onChange, onLoadNormalized } = await mount(true);
    expect(onChange.mock.calls).toEqual([]);
    expect(JSON.stringify(onLoadNormalized.mock.calls.at(-1)?.[0])).toContain('branding.logoUrl');
  });

  it('without the handler, reports it through onChange as before', async () => {
    const { onChange } = await mount(false);
    expect(onChange).toHaveBeenCalled();
  });

  it('reports a removed block', async () => {
    const { onChange } = await mount(true);
    await selectOutlineItem(0);
    fireEvent.keyDown(document, { key: 'Delete', code: 'Delete' });
    fireEvent.keyUp(document, { key: 'Delete', code: 'Delete' });
    await settle(300);
    expect((onChange.mock.calls.at(-1)?.[0] as { content: unknown[] } | undefined)?.content).toHaveLength(1);
  });

  it("reports an edit of a selected block's field", async () => {
    const { onChange } = await mount(true);
    await selectOutlineItem(0);
    const input = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('[class*="_PuckFields_"] input[type="text"]');
      if (found === null) throw new Error('the logo fields are not shown');
      return found;
    });
    fireEvent.change(input, { target: { value: 'Our shop' } });
    await settle(500);
    expect(JSON.stringify(onChange.mock.calls.at(-1)?.[0])).toContain('Our shop');
  });
});
