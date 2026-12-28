import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * What the e-mail pane knows about the document under it, once a host has
 * mounted it empty and then handed it the content under a new `editorKey`.
 * Puck is replaced by a stand-in that keeps the props the pane gives it, so a
 * change and an action can be put to the pane as Puck would put them.
 */
const { apiClient, puck } = vi.hoisted(() => ({
  apiClient: { get: vi.fn(async () => ({ data: [], items: [] })), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  puck: { current: null as null | { data: unknown; onChange: (d: unknown) => void; onAction: (a: unknown, s: unknown) => unknown } },
}));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient };
});
vi.mock('@puckeditor/core', async () => {
  const actual = await vi.importActual<typeof import('@puckeditor/core')>('@puckeditor/core');
  function Puck(props: { data: unknown; onChange: (d: unknown) => void; onAction: (a: unknown, s: unknown) => unknown }) {
    puck.current = props;
    return <div data-testid="puck-stand-in" />;
  }
  return { ...actual, Puck };
});

const { EmailEditorPane } = await import('@endora-commerce/page-builder-admin/email');

const EMPTY = { root: { props: {} }, content: [] };

function column(id: string, content: unknown[] = []) {
  return { type: 'transactional_emails.EmailColumn', props: { id, span: 6, content } };
}
function row(id: string) {
  return {
    type: 'transactional_emails.EmailRow',
    props: { id, content: [column(`${id}-a`, [{ type: 'transactional_emails.EmailText', props: { id: `${id}-t`, text: 'Kept' } }]), column(`${id}-b`)] },
  };
}
function documentWith(...rows: string[]) {
  return { root: { props: {} }, content: [{ type: 'transactional_emails.EmailHeading', props: { id: 'h', text: 'Heading' } }, ...rows.map(row)] };
}

afterEach(() => {
  cleanup();
  puck.current = null;
});

const picker = () => screen.queryByRole('dialog', { name: /pageBuilder\.rowLayout\.title|Choose column layout/ });
const flush = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });

function mountEmptyThenLoaded() {
  const onChange = vi.fn();
  const ui = (data: unknown, editorKey: string) => (
    <TranslationProvider language="en" initialBundle={{}}>
      {withSession(<EmailEditorPane data={data as never} onChange={onChange} onLoadNormalized={vi.fn()} editorKey={editorKey} />, {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['transactional_emails', 'newsletter'] }),
      })}
    </TranslationProvider>
  );
  const view = render(ui(EMPTY, 'mail:global:'));
  view.rerender(ui(documentWith('row-saved'), 'mail:global:en-US'));
  return { ...view, onChange, ui };
}

describe('the e-mail canvas (issue #3179)', () => {
  it('opens at a width that holds an e-mail, not at the width of the window', () => {
    mountEmptyThenLoaded();
    const { ui, viewports } = puck.current as unknown as {
      ui: { viewports: { current: { width: number } } };
      viewports: Array<{ width: number }>;
    };
    expect(ui.viewports.current.width).toBe(640);
    expect(viewports.map((viewport) => viewport.width)).toEqual([360, 640, 1280]);
  });
});

describe('the e-mail pane after the document under it has changed', () => {
  it('a row the operator adds after the load still opens the column layout picker', async () => {
    const { onChange } = mountEmptyThenLoaded();
    expect(puck.current).not.toBeNull();
    await act(async () => puck.current!.onChange(documentWith('row-saved', 'row-new')));
    await flush();
    expect(onChange).toHaveBeenCalled();
    expect(picker()).not.toBeNull();
  });

  it('a change to the loaded document does not take its own row for a new one', async () => {
    mountEmptyThenLoaded();
    const edited = documentWith('row-saved');
    (edited.content[0] as { props: { text: string } }).props.text = 'Edited';
    await act(async () => puck.current!.onChange(edited));
    await flush();
    expect(picker()).toBeNull();
  });

  it('an action refused right after the load is refused against the loaded document, which stays', async () => {
    const { onChange } = mountEmptyThenLoaded();
    const loaded = documentWith('row-saved');
    // A column moved out of its row onto the e-mail itself: the guard refuses it
    // when it can see, in the document it holds, that the item moved is a column.
    const verdict = puck.current!.onAction(
      { type: 'move', sourceIndex: 0, sourceZone: 'row-saved:content', destinationIndex: 0, destinationZone: 'root:default-zone' },
      { data: loaded, ui: {} },
    );
    expect(verdict).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(JSON.stringify(puck.current!.data)).toContain('row-saved');
  });
});
