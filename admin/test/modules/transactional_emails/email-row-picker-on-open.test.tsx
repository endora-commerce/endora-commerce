import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { StrictMode, type ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * The e-mail pane is mounted before the document it edits has arrived: a host
 * renders it with an empty canvas while the content loads, then hands it the
 * content under a new `editorKey`. The rows already in that content were laid
 * out by somebody; the column layout picker is for a row the operator adds.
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

const EMPTY = { root: { props: {} }, content: [] };

/**
 * A row with its columns in its slot and no `zones` of its own yet: Puck
 * registers each column's zone as the canvas mounts, and reports the document
 * once that has added them — before anybody has touched it.
 */
function rowDocument(rowId: string, text: string) {
  const columns = [
    {
      type: 'transactional_emails.EmailColumn',
      props: {
        id: `${rowId}-a`,
        span: 6,
        content: [{ type: 'transactional_emails.EmailText', props: { id: `${rowId}-t`, text, align: 'left' } }],
      },
    },
    { type: 'transactional_emails.EmailColumn', props: { id: `${rowId}-b`, span: 6, content: [] } },
  ];
  return {
    root: { props: {} },
    content: [
      { type: 'transactional_emails.EmailHeading', props: { id: `${rowId}-h`, text: 'Heading', align: 'left', level: 'h2' } },
      {
        type: 'transactional_emails.EmailRow',
        props: { id: rowId, gap: 16, verticalAlign: 'top', content: columns },
      },
    ],
  };
}

afterEach(() => cleanup());

// userEvent moves the pointer before each click, and Puck's drag listener on
// the body asks jsdom what lies under it, which jsdom does not implement.
const elementsFromPoint = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
beforeAll(() => {
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] });
});
afterAll(() => {
  if (elementsFromPoint) Object.defineProperty(document, 'elementsFromPoint', elementsFromPoint);
  else delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
});

const settle = (ms: number) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });

const picker = () => screen.queryByRole('dialog', { name: /pageBuilder\.rowLayout\.title|Choose column layout/ });

type PaneProps = Partial<Parameters<typeof EmailEditorPane>[0]>;

function harness() {
  const onChange = vi.fn();
  const onLoadNormalized = vi.fn();
  const ui = (props: PaneProps): ReactElement => (
    <StrictMode>
      <TranslationProvider language="en" initialBundle={{}}>
        {withSession(
          <EmailEditorPane
            data={EMPTY as never}
            onChange={onChange}
            onLoadNormalized={onLoadNormalized}
            editorKey="mail:global:"
            {...props}
          />,
          {
            session: adminSession({ permissions: ['*'] }),
            presence: modulePresence({ present: ['transactional_emails', 'newsletter'] }),
          },
        )}
      </TranslationProvider>
    </StrictMode>
  );
  return { onChange, onLoadNormalized, ui };
}

async function mountedEmptyThenLoaded(extra: PaneProps = {}) {
  const h = harness();
  const view = render(h.ui(extra));
  await waitFor(() => expect(view.container.querySelector('[class*="Puck"]')).not.toBeNull(), { timeout: 10_000 });
  await settle(300);
  view.rerender(h.ui({ ...extra, data: rowDocument('row-saved', 'Saved text') as never, editorKey: 'mail:global:en-US' }));
  await settle(800);
  return { ...view, ...h };
}

/** Edits the heading — the first block — through its fields panel. */
async function editHeading(value: string) {
  await selectOutlineItem(0);
  const input = await waitFor(() => {
    const found = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      '[class*="_PuckFields_"] input[type="text"], [class*="_PuckFields_"] textarea',
    );
    if (found === null) throw new Error('the heading fields are not shown');
    return found;
  });
  fireEvent.change(input, { target: { value } });
  await settle(600);
}

describe('the column layout picker and rows that were already there', () => {
  it('opening a saved e-mail that holds a row asks nothing and reports no edit', async () => {
    const { onChange } = await mountedEmptyThenLoaded();
    expect(picker()).toBeNull();
    expect(onChange.mock.calls).toEqual([]);
  });

  it('the first edit after opening does not ask about the row that was already there', async () => {
    const { onChange } = await mountedEmptyThenLoaded();
    await editHeading('Edited heading');
    expect(JSON.stringify(onChange.mock.calls.at(-1)?.[0])).toContain('Edited heading');
    expect(picker()).toBeNull();
  });

  it('switching to a language whose content holds other rows asks nothing either', async () => {
    const view = await mountedEmptyThenLoaded();
    view.rerender(view.ui({ data: rowDocument('row-pl', 'Tekst') as never, editorKey: 'mail:global:pl-PL' }));
    await settle(800);
    expect(picker()).toBeNull();
    expect(view.onChange.mock.calls).toEqual([]);
    await editHeading('Nagłówek po zmianie');
    expect(JSON.stringify(view.onChange.mock.calls.at(-1)?.[0])).toContain('row-pl');
    expect(picker()).toBeNull();
  });

  it('a template the operator applies, holding a row, is taken as laid out', async () => {
    const user = userEvent.setup();
    const extra: PaneProps = {
      onListTemplatesForApply: vi.fn(async () => [{ id: 'tpl-row', label: 'Two columns' }]),
      onResolveTemplateLayout: vi.fn(async () => rowDocument('row-template', 'From the template') as never),
    };
    const view = await mountedEmptyThenLoaded(extra);
    await user.click(screen.getByRole('button', { name: /common\.action\.more|More/ }));
    await user.click(await screen.findByRole('menuitem', { name: /pageBuilder\.applyTemplate\.button|Apply template/ }));
    const dialog = await screen.findByRole('dialog', { name: /pageBuilder\.applyTemplate\.title|Apply template/ });
    const confirm = within(dialog).getByRole('button', { name: /pageBuilder\.applyTemplate\.confirm|Apply/ });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await settle(800);
    expect(JSON.stringify(view.onChange.mock.calls.at(-1)?.[0])).toContain('row-template');
    expect(picker()).toBeNull();
  });
});
