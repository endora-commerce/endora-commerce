import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * Issue #3238 — the shared e-mail pane read-only (`readOnly`, default `false`).
 *
 * A host opens it read-only for an operator who may read an e-mail and not
 * change it. Nothing on the canvas reaches the host: no load completion, no
 * removed block, no field edit. Nothing past the canvas is offered either: no
 * block palette, no row layout actions, no template or Clear canvas entries,
 * and the undo and redo shortcuts do not reach the editor. Each case has its
 * control in an editable pane.
 */
const { apiClient } = vi.hoisted(() => ({
  apiClient: { get: vi.fn(async () => ({ data: [], items: [] })), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient };
});

const { EmailEditorPane } = await import('@endora-commerce/page-builder-admin/email');
const { selectOutlineItem } = await import('../modules/cms/page-builder-editor-harness');

const DOCUMENT = {
  root: { props: {} },
  content: [
    { type: 'transactional_emails.EmailLogo', props: { id: 'logo-1', alt: 'Shop', width: 160, align: 'center' } },
    { type: 'transactional_emails.EmailHeading', props: { id: 'heading-1', text: 'Heading', align: 'left', level: 'h2' } },
  ],
};

afterEach(() => cleanup());

// Puck's drag listener asks jsdom what lies under the pointer, which jsdom does not implement.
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

async function mount(readOnly: boolean | undefined) {
  const onChange = vi.fn();
  const onLoadNormalized = vi.fn();
  const view = render(
    <StrictMode>
      <TranslationProvider language="en" initialBundle={{}}>
        {withSession(
          <EmailEditorPane
            data={DOCUMENT as never}
            onChange={onChange}
            onLoadNormalized={onLoadNormalized}
            editorKey="t3238"
            onSaveAsTemplate={vi.fn()}
            onListTemplatesForApply={vi.fn(async () => [])}
            onResolveTemplateLayout={vi.fn(async () => DOCUMENT as never)}
            {...(readOnly === undefined ? {} : { readOnly })}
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

function pressDelete(): void {
  fireEvent.keyDown(document, { key: 'Delete', code: 'Delete' });
  fireEvent.keyUp(document, { key: 'Delete', code: 'Delete' });
}

/** Ctrl+Z, as Puck's hotkey monitor reads it: the modifier held, then the key. */
function pressUndo(): void {
  fireEvent.keyDown(document, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
  fireEvent.keyDown(document, { key: 'z', code: 'KeyZ', ctrlKey: true });
  fireEvent.keyUp(document, { key: 'z', code: 'KeyZ', ctrlKey: true });
  fireEvent.keyUp(document, { key: 'Control', code: 'ControlLeft' });
}

function drawerItems(): Element[] {
  return [...document.querySelectorAll('[class*="_DrawerItem_"]')];
}

describe('the e-mail pane, read-only (issue #3238)', () => {
  it('reports neither the load completion nor anything else to the host', async () => {
    const { onChange, onLoadNormalized } = await mount(true);
    expect(onLoadNormalized).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('removes nothing on Delete', async () => {
    const { onChange } = await mount(true);
    await selectOutlineItem(0);
    pressDelete();
    await settle(300);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports no field edit, and shows the fields read-only', async () => {
    const { onChange } = await mount(true);
    await selectOutlineItem(0);
    const input = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('[class*="_PuckFields_"] input[type="text"]');
      if (found === null) throw new Error('the logo fields are not shown');
      return found;
    });
    expect(input.readOnly || input.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'Our shop' } });
    await settle(500);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps the undo and redo shortcuts from the editor', async () => {
    await mount(true);
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    try {
      pressUndo();
      expect(reached.mock.calls.map(([event]) => (event as KeyboardEvent).code)).not.toContain('KeyZ');
    } finally {
      document.removeEventListener('keydown', reached);
    }
  });

  it('offers no block palette and no template or Clear canvas entries', async () => {
    await mount(true);
    expect(drawerItems()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /common\.action\.more/ })).toBeNull();
  });

  it('an editable pane, the default, offers all of it and lets the shortcuts through', async () => {
    const { onChange } = await mount(undefined);
    expect(drawerItems().length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /common\.action\.more/ }).length).toBeGreaterThan(0);
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    try {
      pressUndo();
      expect(reached.mock.calls.map(([event]) => (event as KeyboardEvent).code)).toContain('KeyZ');
    } finally {
      document.removeEventListener('keydown', reached);
    }
    await selectOutlineItem(0);
    pressDelete();
    await settle(300);
    expect((onChange.mock.calls.at(-1)?.[0] as { content: unknown[] } | undefined)?.content).toHaveLength(1);
  });
});
