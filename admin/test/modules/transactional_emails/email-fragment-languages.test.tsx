import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { withLocalStorage } from '../../helpers/with-local-storage';

/**
 * Issue #3776 — an e-mail block or template is written in the sales channels' content
 * languages, as an e-mail is (#2457). The block and template editor offers the languages the
 * API says it may be written in, beside the ones it already holds, by name; a language with no
 * text yet opens on an empty canvas and is added by saving it. A new block or template leaves
 * its languages to the server, which knows the channels.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, useAuth: () => ({ hasPermission: () => true }) };
});

// Puck needs an iframe and a layout engine, and nothing here is about the canvas.
vi.mock('../../../../packages/modules/transactional_emails/src/admin/components/EmailEditorPane', () => ({
  EmailEditorPane: ({ onChange }: { onChange?: (data: unknown) => void }): ReactElement => (
    <div data-testid="canvas-stub">
      canvas
      <button
        type="button"
        onClick={() => onChange?.({ root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 'd1', text: 'Fußzeile' } }] })}
      >
        edit-canvas
      </button>
    </div>
  ),
}));

const { EmailFragmentEditor } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/pages/EmailFragmentEditor'
);
const { EmailBlocksPage } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/pages/EmailBlocksPage'
);
const { EmailTemplatesPage } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/pages/EmailTemplatesPage'
);

function bundleOf(pkg: string, language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${pkg}/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

const en = bundleOf('transactional_emails', 'en');
const pl = bundleOf('transactional_emails', 'pl');
const core = bundleOf('_i18n', 'en');

function copy(key: string): string {
  const value = en[key];
  if (!value) throw new Error(`transactional_emails/i18n/en.json carries no "${key}"`);
  return value;
}

const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });

const written = { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't1', text: 'Footer' } }] };
const empty = { root: { props: {} }, content: [] };

/** Stored in English, Polish and a Czech the channels no longer offer; the channels offer German too. */
const fragment = {
  id: 'fragment-1',
  code: 'footer',
  name: 'Shop footer',
  active: true,
  isSystem: false,
  scope: 'global',
  languages: ['en-US', 'pl-PL', 'cs-CZ'],
  editableLanguages: ['en-US', 'pl-PL', 'de-DE'],
  description: null,
  content: { 'en-US': written, 'pl-PL': written, 'cs-CZ': written },
  salesChannelIds: [],
  version: 4,
};

function renderAt(path: string, routePath: string, element: ReactElement): void {
  renderWithI18n(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={routePath} element={element} />
      </Routes>
    </MemoryRouter>,
    { transactional_emails: en, core },
    { language: 'en' },
  );
}

let put: ReturnType<typeof vi.spyOn>;
let post: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  withLocalStorage();
  vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (/\/transactional-emails\/(blocks|templates)\/fragment-1$/.test(path)) {
      return Promise.resolve({ data: fragment } as never);
    }
    return Promise.resolve({ data: { items: [] } } as never);
  });
  put = vi.spyOn(apiClient, 'put').mockImplementation((path: string) => {
    const language = path.split('/').pop()!;
    return Promise.resolve({
      data: {
        ...fragment,
        languages: fragment.languages.includes(language) ? fragment.languages : [...fragment.languages, language],
        content: { ...fragment.content, [language]: empty },
        version: fragment.version + 1,
      },
    } as never);
  });
  post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { ...fragment, id: 'new' } } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(['block', 'template'] as const)('EmailFragmentEditor (%s) — its languages (#3776)', (kind) => {
  async function open(): Promise<HTMLSelectElement> {
    renderAt(
      `/transactional-emails/${kind}s/fragment-1`,
      `/transactional-emails/${kind}s/:id`,
      <EmailFragmentEditor kind={kind} />,
    );
    await screen.findByRole('heading', { level: 1, name: 'Shop footer' });
    return screen.getByLabelText(copy('editor.language')) as HTMLSelectElement;
  }

  it('offers every language it may be written in, and the ones it holds, by name', async () => {
    const language = await open();
    const offered = ['en-US', 'pl-PL', 'de-DE', 'cs-CZ'];
    expect(Array.from(language.options).map((option) => option.value)).toEqual(offered);
    expect(Array.from(language.options).map((option) => option.textContent)).toEqual(offered.map((code) => names.of(code)));
  });

  it('opens a language with no text yet on an empty canvas, says so, and adds it on save', async () => {
    const language = await open();
    expect(screen.queryByText(copy('editor.languageEmptyHint').replace('{language}', names.of('de-DE')!))).toBeNull();

    fireEvent.change(language, { target: { value: 'de-DE' } });
    expect(language.value).toBe('de-DE');
    expect(await screen.findByText(copy('editor.languageEmptyHint').replace('{language}', names.of('de-DE')!))).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: copy('editor.save') }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const [path, body] = put.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe(`/api/v1/admin/transactional-emails/${kind}s/fragment-1/content/de-DE`);
    // Not the English text under a German name.
    expect(body).toEqual({ content: empty, expectedVersion: 4 });
  });

  it('asks before a language switch throws away unsaved work in a new language, and keeps it on Stay', async () => {
    const language = await open();
    fireEvent.change(language, { target: { value: 'de-DE' } });
    fireEvent.click(screen.getByRole('button', { name: 'edit-canvas' }));

    fireEvent.change(language, { target: { value: 'pl-PL' } });
    const dialog = await screen.findByRole('dialog', { name: core['form.unsavedChanges.title']! });
    fireEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.stay']! }));
    expect(language.value).toBe('de-DE');

    fireEvent.click(screen.getByRole('button', { name: copy('editor.save') }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const [path, body] = put.mock.calls[0] as [string, { content: { content: Array<{ props: { text: string } }> } }];
    expect(path).toBe(`/api/v1/admin/transactional-emails/${kind}s/fragment-1/content/de-DE`);
    expect(body.content.content[0]?.props.text).toBe('Fußzeile');
  });

  it('does not call a language with text empty', async () => {
    const language = await open();
    fireEvent.change(language, { target: { value: 'pl-PL' } });
    expect(language.value).toBe('pl-PL');
    expect(screen.queryByText(copy('editor.languageEmptyHint').replace('{language}', names.of('pl-PL')!))).toBeNull();
  });
});

describe.each([
  ['block', EmailBlocksPage, 'blocks.create', 'blocks.empty', '/api/v1/admin/transactional-emails/blocks'],
  ['template', EmailTemplatesPage, 'templates.create', 'templates.empty', '/api/v1/admin/transactional-emails/templates'],
] as const)('a new e-mail %s (#3776)', (_kind, Page, createKey, emptyKey, endpoint) => {
  it('leaves its languages to the server', async () => {
    renderAt('/', '/', <Page />);
    // The empty list's own Create button: the header's, drawn while the list loads, goes when it is empty.
    await screen.findByText(copy(emptyKey));
    fireEvent.click(await screen.findByRole('button', { name: copy(createKey) }));
    const dialog = await screen.findByRole('dialog', { name: copy(createKey) });
    fireEvent.change(within(dialog).getByRole('textbox', { name: copy('create.field.code') }), {
      target: { value: 'footer_de' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: copy('create.field.name') }), {
      target: { value: 'Footer' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: copy(createKey) }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const [path, body] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe(endpoint);
    expect(body).toEqual({ code: 'footer_de', name: 'Footer' });
  });
});

describe('the empty-language hint ships in both languages', () => {
  it('is translated, with its placeholder', () => {
    expect(en['editor.languageEmptyHint']).toContain('{language}');
    expect(pl['editor.languageEmptyHint']).toContain('{language}');
    expect(pl['editor.languageEmptyHint']).not.toBe(en['editor.languageEmptyHint']);
  });
});
