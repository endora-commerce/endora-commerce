import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ADMIN_PREFERENCES_DEFAULTS, type AdminPreferences } from '@endora-commerce/contracts';
import { AuthProvider, apiClient } from '@endora-commerce/admin-kit/lib';
import { adminSession } from '../helpers/render-with-session';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { withLocalStorage } from '../helpers/with-local-storage';
import { withViewportWidth } from '../helpers/with-viewport-width';
import {
  PAGE_BUILDER_EDITOR_SETTINGS_STORAGE_KEY,
  PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH,
  PageBuilderEditorLayout,
  usePageBuilderEditorSettingsPanel,
  type PageBuilderEditorSettingsPanel,
} from '../../../packages/page-builder-admin/src/chrome/PageBuilderEditorLayout';

/**
 * The shell every Page Builder editor shares — the CMS page, block and template
 * editors, the blog post and category editors, and the e-mail editors.
 *
 * The Page Builder is what an editor spends the session in, so it is the main
 * column; the metadata and scope cards are a secondary panel beside it that can
 * be put away. jsdom lays nothing out, so nothing here is about pixels: these
 * assert the things a layout is made of that markup can carry — which regions
 * exist and what they are called, the order the keyboard meets them in, what
 * lives inside the panel, and what the disclosure control says and does.
 */

const bundle = {
  core: {
    'pageBuilder.editorLayout.settings': 'Settings',
    'pageBuilder.editorLayout.builder': 'Page Builder',
    'pageBuilder.editorLayout.hideSettings': 'Hide settings',
    'pageBuilder.editorLayout.showSettings': 'Show settings',
  },
};

let panel: PageBuilderEditorSettingsPanel | null = null;

function Harness({ isNew = false }: { isNew?: boolean }): ReactElement {
  const settingsPanel = usePageBuilderEditorSettingsPanel(isNew);
  panel = settingsPanel;
  return (
    <PageBuilderEditorLayout
      settingsPanel={settingsPanel}
      header={<h1>Home page</h1>}
      settings={
        <>
          <label>
            Name
            <input data-testid="name-field" />
          </label>
          <div data-testid="scope-card">Scope</div>
        </>
      }
      canvasBar={<div data-testid="language-tabs">en-US</div>}
      builder={<button type="button">Canvas</button>}
    />
  );
}

const PREFERENCES_URL = '/api/v1/admin/me/preferences';

/** What the server holds for the signed-in administrator; a session opens with it. */
let server: Record<string, string>;
/** The requests that saved a choice, in order. */
let saved: unknown[];

const preferencesOf = (choice: Record<string, string>): AdminPreferences => ({
  ...structuredClone(ADMIN_PREFERENCES_DEFAULTS),
  pageBuilderSettingsPanel: { ...choice },
});

/** `ui` under the real session of an administrator, over what `server` holds — or nothing loaded. */
function signedIn(ui: ReactElement, preferences: AdminPreferences | null = preferencesOf(server)): ReactElement {
  return <AuthProvider initial={{ ...adminSession({ permissions: ['*'] }), preferences }}>{ui}</AuthProvider>;
}

function renderSignedIn(ui: ReactElement, copy: typeof bundle) {
  return renderWithI18n(signedIn(ui), copy);
}

function toggle(): HTMLElement {
  return screen.getByRole('button', { name: /settings/i });
}

/** `a` comes before `b` in document order — the order Tab meets them in. */
function precedes(a: Element, b: Element): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** Wide enough for the settings panel to be a column beside the builder. */
const WIDE = 1920;
/** A common laptop width, below the two-column breakpoint. */
const NARROW = 1440;

beforeEach(() => {
  withLocalStorage();
  withViewportWidth(WIDE);
  panel = null;
  server = {};
  saved = [];
  vi.spyOn(apiClient, 'patch').mockImplementation(async (_path: string, body: unknown) => {
    saved.push(body);
    Object.assign(server, (body as AdminPreferences).pageBuilderSettingsPanel);
    return { data: preferencesOf(server) } as never;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PageBuilderEditorLayout — regions', () => {
  it('names the Page Builder and the settings panel as separate regions with headings', () => {
    renderSignedIn(<Harness />, bundle);

    const builder = screen.getByRole('region', { name: 'Page Builder' });
    const settings = screen.getByRole('complementary', { name: 'Settings' });

    expect(within(builder).getByRole('heading', { level: 2, name: 'Page Builder' })).toBeTruthy();
    expect(within(settings).getByRole('heading', { level: 2, name: 'Settings' })).toBeTruthy();
    expect(within(builder).getByRole('button', { name: 'Canvas' })).toBeTruthy();
  });

  it('keeps the metadata fields and the scope card inside the settings panel, not the builder', () => {
    renderSignedIn(<Harness />, bundle);

    const settings = screen.getByRole('complementary', { name: 'Settings' });
    const builder = screen.getByRole('region', { name: 'Page Builder' });

    expect(within(settings).getByTestId('name-field')).toBeTruthy();
    expect(within(settings).getByTestId('scope-card')).toBeTruthy();
    expect(within(builder).queryByTestId('name-field')).toBeNull();
    // Metadata first, scope below it — the order the cards are handed in.
    expect(precedes(screen.getByTestId('name-field'), screen.getByTestId('scope-card'))).toBe(true);
  });

  it('puts the language tabs with the builder they switch, outside the settings panel', () => {
    renderSignedIn(<Harness />, bundle);

    const settings = screen.getByRole('complementary', { name: 'Settings' });
    expect(within(settings).queryByTestId('language-tabs')).toBeNull();
    expect(
      precedes(screen.getByTestId('language-tabs'), screen.getByRole('button', { name: 'Canvas' })),
    ).toBe(true);
  });

  it('orders the page: header, the disclosure control, the panel it controls, then the builder', () => {
    renderSignedIn(<Harness />, bundle);

    const header = screen.getByRole('heading', { level: 1, name: 'Home page' });
    const settings = screen.getByRole('complementary', { name: 'Settings' });
    const builder = screen.getByRole('region', { name: 'Page Builder' });

    expect(precedes(header, toggle())).toBe(true);
    // A disclosure's content follows its control, and a dozen form fields come
    // before a canvas holding hundreds of tab stops rather than after it.
    expect(precedes(toggle(), settings)).toBe(true);
    expect(precedes(settings, builder)).toBe(true);
  });
});

describe('PageBuilderEditorLayout — putting the settings panel away', () => {
  it('starts open, and the control says so and points at the panel', () => {
    const { container } = renderSignedIn(<Harness />, bundle);

    const settings = screen.getByRole('complementary', { name: 'Settings' });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().getAttribute('aria-controls')).toBe(settings.id);
    expect(settings.id).not.toBe('');
    expect(toggle().textContent).toContain('Hide settings');
    expect(toggle().getAttribute('type')).toBe('button');
    expect(container.querySelector('[data-settings-open="true"]')).not.toBeNull();
  });

  it('collapses on click: the panel leaves the accessibility tree, the builder stays', () => {
    const { container } = renderSignedIn(<Harness />, bundle);

    fireEvent.click(toggle());

    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toContain('Show settings');
    expect(screen.queryByRole('complementary', { name: 'Settings' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Page Builder' })).toBeTruthy();
    expect(container.querySelector('[data-settings-open="false"]')).not.toBeNull();
  });

  it('keeps the fields mounted while collapsed, so what was typed is still there', () => {
    renderSignedIn(<Harness />, bundle);

    const field = screen.getByTestId('name-field') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'About us' } });
    fireEvent.click(toggle());

    const collapsed = screen.getByTestId('name-field') as HTMLInputElement;
    expect(collapsed).toBe(field);
    expect(collapsed.value).toBe('About us');
    expect(collapsed.closest('[hidden]')).not.toBeNull();

    fireEvent.click(toggle());
    expect((screen.getByTestId('name-field') as HTMLInputElement).value).toBe('About us');
    expect(screen.getByRole('complementary', { name: 'Settings' })).toBeTruthy();
  });

  it('is operable from the keyboard — a native button, not a clickable div', () => {
    renderSignedIn(<Harness />, bundle);
    expect(toggle().tagName).toBe('BUTTON');
    expect(toggle().hasAttribute('disabled')).toBe(false);
    expect(toggle().getAttribute('tabindex')).not.toBe('-1');
  });

  it('remembers the choice for the next editor that opens, on any device', async () => {
    const first = renderSignedIn(<Harness />, bundle);
    fireEvent.click(toggle());
    await waitFor(() => expect(server).toEqual({ wide: 'closed' }));
    first.unmount();

    renderSignedIn(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle());
    await waitFor(() => expect(server).toEqual({ wide: 'open' }));
  });
});

describe('PageBuilderEditorLayout — the panel opens itself when it is needed', () => {
  it('opens for a new entity whatever was remembered: name and scope come before the canvas', () => {
    server = { wide: 'closed' };

    renderSignedIn(<Harness isNew />, bundle);

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('complementary', { name: 'Settings' })).toBeTruthy();
    // Opening for a new entity is the screen's decision, not the operator's.
    expect(saved).toEqual([]);
  });

  it('reopens when the same screen is reused for a new entity', () => {
    server = { wide: 'closed' };
    const view = renderSignedIn(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    view.rerender(signedIn(<Harness isNew />));

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('reveal() opens a collapsed panel without overwriting the remembered choice', () => {
    renderSignedIn(<Harness />, bundle);
    fireEvent.click(toggle());
    expect(screen.queryByRole('complementary', { name: 'Settings' })).toBeNull();

    act(() => panel!.reveal());

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('complementary', { name: 'Settings' })).toBeTruthy();
    expect(saved).toEqual([{ pageBuilderSettingsPanel: { wide: 'closed' } }]);
  });
});

describe('PageBuilderEditorLayout — a refusal is shown with the panel it is about', () => {
  it('brings the top of the editor into view on reveal(): the message first, the fields under it', () => {
    // The refusal is announced in the header, above the panel. Scrolling the
    // panel alone into view — it can be two screens tall — pushes the message
    // that explains why it opened off the top.
    const scrolled: Array<{ element: Element; options: unknown }> = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element, options?: unknown): void {
      scrolled.push({ element: this, options });
    };
    try {
      withViewportWidth(NARROW);
      renderSignedIn(<Harness />, bundle);

      act(() => panel?.reveal());

      expect(scrolled).toHaveLength(1);
      const target = scrolled[0]!.element;
      expect(target.contains(screen.getByRole('heading', { level: 1, name: 'Home page' }))).toBe(true);
      expect(target.contains(screen.getByRole('complementary', { name: 'Settings' }))).toBe(true);
      expect(scrolled[0]!.options).toEqual({ block: 'start' });
      // Clear of the sticky top bar, so the header is not scrolled under it.
      expect(target.className).toMatch(/scroll-mt-/);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('does not scroll when the operator toggles the panel themselves', () => {
    const calls: unknown[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(options?: unknown): void {
      calls.push(options);
    };
    try {
      renderSignedIn(<Harness />, bundle);
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(calls).toHaveLength(0);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

describe('PageBuilderEditorLayout — the default follows the room there is', () => {
  it('starts collapsed where the panel would sit above the canvas, so the builder is on the first screen', () => {
    withViewportWidth(NARROW);
    renderSignedIn(<Harness />, bundle);

    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toContain('Show settings');
    expect(screen.queryByRole('complementary', { name: 'Settings' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Canvas' })).toBeTruthy();
  });

  it('does not treat the old 1536px breakpoint as room enough', () => {
    expect(PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH).toBeGreaterThan(1536);
    withViewportWidth(1536);
    renderSignedIn(<Harness />, bundle);

    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('starts open exactly at the two-column width', () => {
    withViewportWidth(PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH);
    renderSignedIn(<Harness />, bundle);

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('lets a remembered choice win over the width, both ways', () => {
    withViewportWidth(NARROW);
    server = { narrow: 'open', wide: 'closed' };
    const first = renderSignedIn(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    first.unmount();

    withViewportWidth(WIDE);
    renderSignedIn(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('still opens for a new entity on a narrow screen: name and scope come before the canvas', () => {
    withViewportWidth(NARROW);
    renderSignedIn(<Harness isNew />, bundle);

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('still opens on reveal() on a narrow screen, without recording a choice', () => {
    withViewportWidth(NARROW);
    renderSignedIn(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    act(() => panel?.reveal());

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(saved).toEqual([]);
  });

  it('places the panel beside the builder only from the two-column width', () => {
    const { container } = renderSignedIn(<Harness />, bundle);
    const grid = container.querySelector('[data-settings-open="true"]');

    expect(grid?.className).toContain(`min-[${PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH}px]:grid-cols-`);
    expect(grid?.className).not.toContain('2xl:');
  });
});

/**
 * Issue #1511 (UX audit CONTENT-01) — below the two-column width the settings
 * used to be a two-column wall of cards **above** the canvas, pushing the main
 * task a screen down (Serial Position). Now the canvas keeps its row at every
 * width and the open panel is a sheet laid over its inline end; and at every
 * width the groups sit in **one** panel rather than one card each (Common
 * Region). jsdom lays nothing out, so these read the markup a layout is made of.
 */
describe('PageBuilderEditorLayout — the settings are a sheet over the canvas, not a block above it', () => {
  it('never gives the open panel a row of its own above the canvas', () => {
    withViewportWidth(NARROW);
    const { container } = renderSignedIn(<Harness isNew />, bundle);
    const grid = container.querySelector('[data-settings-open="true"]')!;
    const settings = screen.getByRole('complementary', { name: 'Settings' });
    const builder = screen.getByRole('region', { name: 'Page Builder' });

    // No single-column stack, no balanced card columns ahead of the canvas.
    expect(grid.className).not.toMatch(/(^|\s)grid-cols-1(\s|$)/);
    expect(settings.innerHTML).not.toContain('columns-2');
    // The sheet and the canvas share the canvas's row; the sheet is laid over it.
    expect(builder.className).toMatch(/(^|\s)row-start-2(\s|$)/);
    expect(settings.className).toMatch(/max-\[1799px\]:row-start-2/);
    expect(settings.className).toMatch(/max-\[1799px\]:justify-self-end/);
    expect(settings.className).toMatch(/max-\[1799px\]:z-/);
    // …and becomes a column beside it again from the two-column width.
    expect(settings.className).toContain(`min-[${PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH}px]:col-start-3`);
  });

  it('keeps the canvas the same width whether the panel is open or not, below the two-column width', () => {
    withViewportWidth(NARROW);
    renderSignedIn(<Harness isNew />, bundle);
    const open = screen.getByRole('region', { name: 'Page Builder' }).className;
    fireEvent.click(toggle());
    const closed = screen.getByRole('region', { name: 'Page Builder' }).className;
    const narrowClasses = (classes: string): string[] =>
      classes.split(/\s+/).filter((c) => !c.startsWith('min-['));
    expect(narrowClasses(open)).toEqual(narrowClasses(closed));
  });

  it('renders the groups inside one titled panel, not one card per group', () => {
    renderSignedIn(<Harness />, bundle);
    const settings = screen.getByRole('complementary', { name: 'Settings' });
    const cards = settings.querySelectorAll('[data-slot="card"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.contains(screen.getByTestId('name-field'))).toBe(true);
    expect(cards[0]!.contains(screen.getByTestId('scope-card'))).toBe(true);
    // The panel's title is shown, not only announced: the sheet needs a name on screen.
    const heading = within(settings).getByRole('heading', { level: 2, name: 'Settings' });
    expect(heading.className).not.toContain('sr-only');
  });

  it('closes the sheet on Escape and hands focus back to the control that opened it', async () => {
    withViewportWidth(NARROW);
    renderSignedIn(<Harness />, bundle);
    fireEvent.click(toggle());
    const field = screen.getByTestId('name-field');
    field.focus();

    fireEvent.keyDown(field, { key: 'Escape' });

    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
    expect(saved).toEqual([{ pageBuilderSettingsPanel: { narrow: 'open' } }]);
    // Saved behind the first choice, once that one is answered.
    await waitFor(() => expect(server).toEqual({ narrow: 'closed' }));
  });

  it('leaves Escape to a control in the sheet that answered it first (a listbox, a combobox)', () => {
    withViewportWidth(NARROW);
    renderSignedIn(<Harness isNew />, bundle);
    const field = screen.getByTestId('name-field');
    field.addEventListener('keydown', (event) => event.preventDefault());

    fireEvent.keyDown(field, { key: 'Escape' });

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('does not close the column on Escape where it sits beside the canvas', () => {
    withViewportWidth(WIDE);
    renderSignedIn(<Harness />, bundle);
    fireEvent.keyDown(screen.getByTestId('name-field'), { key: 'Escape' });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });
});

/** Issue #482 — the choice belongs to the administrator, not to the browser. */
describe('PageBuilderEditorLayout — the choice is the signed-in administrator’s own', () => {
  it('keeps a choice for the wide screens and one for the narrow ones, each saved alone', async () => {
    const wide = renderSignedIn(<Harness />, bundle);
    fireEvent.click(toggle());
    await waitFor(() => expect(server).toEqual({ wide: 'closed' }));
    wide.unmount();

    // The laptop still follows its own default, then its own choice.
    withViewportWidth(NARROW);
    renderSignedIn(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle());
    await waitFor(() => expect(server).toEqual({ wide: 'closed', narrow: 'open' }));
    expect(saved).toEqual([
      { pageBuilderSettingsPanel: { wide: 'closed' } },
      { pageBuilderSettingsPanel: { narrow: 'open' } },
    ]);
  });

  it('follows the default for a stored value it does not understand', () => {
    server = { wide: 'half' };
    renderSignedIn(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('drops the value the browser kept for everybody: not followed, not sent, removed', () => {
    window.localStorage.setItem(PAGE_BUILDER_EDITOR_SETTINGS_STORAGE_KEY, '0');
    renderSignedIn(<Harness />, bundle);

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(window.localStorage.getItem(PAGE_BUILDER_EDITOR_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(saved).toEqual([]);
  });

  it('opens and works in a browser that refuses storage', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('storage is disabled');
    });
    renderSignedIn(<Harness />, bundle);
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('does not move the panel when the preferences load after the editor opened', async () => {
    const load = vi.spyOn(apiClient, 'get').mockImplementation(async () => {
      return { data: preferencesOf({ wide: 'closed' }) } as never;
    });
    renderWithI18n(signedIn(<Harness />, null), bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    expect(load).toHaveBeenCalledWith(PREFERENCES_URL);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(saved).toEqual([]);
  });

  it('does not move the panel when another device chose meanwhile, and opens the next editor with it', async () => {
    vi.spyOn(apiClient, 'get').mockImplementation(async () => {
      return { data: preferencesOf({ wide: 'closed' }) } as never;
    });
    const view = renderWithI18n(signedIn(<Harness key="first" />), bundle);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    view.rerender(signedIn(<Harness key="second" />));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('works without a session above it: the default for the width, a working control, nothing saved', () => {
    withViewportWidth(NARROW);
    renderWithI18n(<Harness />, bundle);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(saved).toEqual([]);
  });

  it('leaves the panel where the administrator put it when the save fails, in the next editor too', async () => {
    vi.spyOn(apiClient, 'patch').mockRejectedValue(new Error('offline'));
    const view = renderWithI18n(signedIn(<Harness key="first" />), bundle);

    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    view.rerender(signedIn(<Harness key="second" />));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(server).toEqual({});
  });
});

describe('PageBuilderEditorLayout — a screen may name its own canvas', () => {
  it('labels the builder region with what the screen composes there', () => {
    function Described(): ReactElement {
      const settingsPanel = usePageBuilderEditorSettingsPanel(false);
      return (
        <PageBuilderEditorLayout
          settingsPanel={settingsPanel}
          header={<h1>Guides</h1>}
          settings={<div>Scope</div>}
          builderLabel="Description"
          builder={<button type="button">Canvas</button>}
        />
      );
    }
    renderSignedIn(<Described />, bundle);

    const builder = screen.getByRole('region', { name: 'Description' });
    expect(within(builder).getByRole('heading', { level: 2, name: 'Description' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Page Builder' })).toBeNull();
  });
});

describe('PageBuilderEditorLayout — a screen with nothing to put away', () => {
  function CanvasOnly(): ReactElement {
    return (
      <PageBuilderEditorLayout
        header={<h1>Order confirmation</h1>}
        canvasBar={
          <label>
            Subject
            <input data-testid="subject-field" />
          </label>
        }
        builder={<button type="button">Canvas</button>}
      />
    );
  }

  it('renders the builder region and the canvas bar without a settings panel or its control', () => {
    renderSignedIn(<CanvasOnly />, bundle);

    expect(screen.getByRole('region', { name: 'Page Builder' })).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByRole('button', { name: /settings/i })).toBeNull();
    expect(
      precedes(screen.getByTestId('subject-field'), screen.getByRole('button', { name: 'Canvas' })),
    ).toBe(true);
    // The canvas bar is not part of the canvas: it is what the canvas is edited under.
    expect(
      within(screen.getByRole('region', { name: 'Page Builder' })).queryByTestId('subject-field'),
    ).toBeNull();
  });
});

describe('PageBuilderEditorLayout — an entity that has no canvas yet', () => {
  function NoCanvas(): ReactElement {
    const settingsPanel = usePageBuilderEditorSettingsPanel(true);
    return (
      <PageBuilderEditorLayout
        settingsPanel={settingsPanel}
        header={<h1>New blog post</h1>}
        canvasBar={<div data-testid="language-tabs">en-US</div>}
        settings={
          <label>
            Name
            <input data-testid="name-field" />
          </label>
        }
        builder={null}
      />
    );
  }

  it('makes the settings the page: a named region, always showing, with no control to hide it', () => {
    server = { narrow: 'closed' };
    withViewportWidth(NARROW);
    renderSignedIn(<NoCanvas />, bundle);

    const settings = screen.getByRole('region', { name: 'Settings' });
    expect(within(settings).getByTestId('name-field')).toBeTruthy();
    expect(screen.getByTestId('name-field').closest('[hidden]')).toBeNull();
    // Nothing to give the room to, so nothing to collapse.
    expect(screen.queryByRole('button', { name: /settings/i })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Page Builder' })).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('keeps the language tabs, which the per-language fields still follow', () => {
    renderSignedIn(<NoCanvas />, bundle);
    expect(precedes(screen.getByTestId('language-tabs'), screen.getByTestId('name-field'))).toBe(true);
  });

  it('does not take the full editor width: a form is not a canvas', () => {
    const { container } = renderSignedIn(<NoCanvas />, bundle);
    expect(container.querySelector('.b2b-page--wide')).toBeNull();
    expect(container.querySelector('.b2b-page')).not.toBeNull();
  });
});

/**
 * Issue #1446 (DS-13) / #1461 (CONTENT-02) — `dirty` arms the kit's unsaved-changes
 * guard over the whole editor: a link out of it asks Save / Discard / Stay.
 */
describe('PageBuilderEditorLayout — unsaved changes', () => {
  const guardBundle = {
    core: {
      ...bundle.core,
      'form.unsavedChanges.title': 'Unsaved changes',
      'form.unsavedChanges.body': 'Save or discard?',
      'form.unsavedChanges.save': 'Save and continue',
      'form.unsavedChanges.saving': 'Saving…',
      'form.unsavedChanges.discard': 'Discard changes',
      'form.unsavedChanges.stay': 'Stay here',
    },
  };

  function DirtyHarness({ dirty, onDiscard }: { dirty: boolean; onDiscard?: () => void }): ReactElement {
    return (
      <>
        <a href="/cms/pages">Back to pages</a>
        <PageBuilderEditorLayout
          header={<h1>Home page</h1>}
          builder={<button type="button">Canvas</button>}
          dirty={dirty}
          onSave={async () => true}
          onDiscard={onDiscard}
        />
      </>
    );
  }

  it('asks before a link leaves a dirty editor', () => {
    renderSignedIn(<DirtyHarness dirty />, guardBundle);
    fireEvent.click(screen.getByRole('link', { name: 'Back to pages' }));
    const dialog = screen.getByRole('dialog', { name: 'Unsaved changes' });
    expect(within(dialog).getByRole('button', { name: 'Save and continue' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Discard changes' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay here' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks nothing while the editor is clean', () => {
    renderSignedIn(<DirtyHarness dirty={false} />, guardBundle);
    let preventedByGuard: boolean | null = null;
    const probe = (e: MouseEvent): void => {
      preventedByGuard = e.defaultPrevented;
      e.preventDefault(); // jsdom does not navigate; keep it from trying
    };
    document.addEventListener('click', probe);
    fireEvent.click(screen.getByRole('link', { name: 'Back to pages' }));
    document.removeEventListener('click', probe);
    expect(preventedByGuard).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
