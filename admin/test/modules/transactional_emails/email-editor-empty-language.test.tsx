import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { withLocalStorage } from '../../helpers/with-local-storage';

/**
 * Issue #3779 — the e-mail editor opened a language with no saved text on another language's
 * subject and body (the English the send falls back to), under the chosen language's name, and a
 * save stored that text as this language's content. A language with no text now opens empty and
 * says so, as the block editor does (#3776); *Copy from {language}* copies another language's
 * subject and body onto the canvas when the operator asks, and nothing is stored until they save.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, useAuth: () => ({ hasPermission: () => true }) };
});

const paneData: unknown[] = [];
/** The document the canvas mounted with under each key: Puck reads `data` only when it mounts. */
const mountedWith = new Map<string, unknown>();

// Puck needs an iframe and a layout engine, and nothing here is about the canvas.
vi.mock('../../../../packages/modules/transactional_emails/src/admin/components/EmailEditorPane', () => ({
  EmailEditorPane: ({
    data,
    onChange,
    editorKey,
  }: {
    data: unknown;
    onChange?: (data: unknown) => void;
    editorKey: string;
  }): ReactElement => {
    paneData.push(data);
    if (!mountedWith.has(editorKey)) mountedWith.set(editorKey, data);
    return (
      <div data-testid="canvas-stub">
        canvas
        <button
          type="button"
          onClick={() => onChange?.({ root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 'd1', text: 'Hallo' } }] })}
        >
          edit-canvas
        </button>
      </div>
    );
  },
}));

const { EmailEditor } = await import('../../../../packages/modules/transactional_emails/src/admin/pages/EmailEditor');

function bundleOf(pkg: string, language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${pkg}/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

const en = bundleOf('transactional_emails', 'en');
const pl = bundleOf('transactional_emails', 'pl');
const core = bundleOf('_i18n', 'en');

function copy(key: string, values: Record<string, string> = {}): string {
  const value = en[key];
  if (!value) throw new Error(`transactional_emails/i18n/en.json carries no "${key}"`);
  return Object.entries(values).reduce((text, [name, v]) => text.replace(`{${name}}`, v), value);
}

const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });
const nameOf = (tag: string): string => names.of(tag)!;

const body = (text: string) => ({
  root: { props: {} },
  content: [{ type: 'transactional_emails.EmailText', props: { id: 't1', text } }],
});
const empty = { root: { props: {} }, content: [] };

/** The text each language holds; German has none, so the server answers German with English. */
const stored: Record<string, { subject: string; content: unknown; source: 'default' | 'global' }> = {
  'en-US': { subject: 'Verify your e-mail', content: body('English body'), source: 'default' },
  'pl-PL': { subject: 'Potwierdź e-mail', content: body('Polska treść'), source: 'default' },
};

function detailIn(language: string) {
  const answered = stored[language] ? language : 'en-US';
  const text = stored[answered]!;
  return {
    code: 'customer_email_verification',
    name: 'Customer e-mail verification',
    ownerModule: 'organizations',
    group: null,
    description: null,
    active: true,
    languages: ['en-US', 'pl-PL'],
    editableLanguages: ['en-US', 'pl-PL', 'de-DE'],
    contentLanguages: Object.keys(stored),
    variables: [],
    scope: { salesChannelId: null, language },
    effective: { subject: text.subject, content: text.content, source: text.source, version: null, language: answered },
    default: { subject: language === 'de-DE' ? '' : text.subject, content: language === 'de-DE' ? empty : text.content },
    hasGlobalOverride: false,
    hasChannelOverride: false,
    deactivatable: false,
    nonDeactivatableReason: null,
  };
}

let get: ReturnType<typeof vi.spyOn>;
let put: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  withLocalStorage();
  paneData.length = 0;
  mountedWith.clear();
  get = vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/sales-channels')) {
      return Promise.resolve({ items: [], page: 1, pageSize: 100, total: 0 } as never);
    }
    if (path.startsWith('/api/v1/admin/transactional-emails/customer_email_verification')) {
      const language = new URLSearchParams(path.split('?')[1] ?? '').get('language') ?? 'en-US';
      return Promise.resolve({ data: detailIn(language) } as never);
    }
    return Promise.resolve({ data: { items: [] } } as never);
  });
  put = vi.spyOn(apiClient, 'put').mockImplementation((_path: string, sent: unknown) => {
    const { subject, content } = sent as { subject: string; content: unknown };
    stored['de-DE'] = { subject, content, source: 'global' };
    return Promise.resolve({ data: { subject, content, source: 'global', version: 1, language: 'de-DE' } } as never);
  });
});

afterEach(() => {
  delete stored['de-DE'];
  vi.restoreAllMocks();
});

function subjectField(): HTMLInputElement {
  return document.getElementById('te-subject') as HTMLInputElement;
}

async function open(): Promise<HTMLSelectElement> {
  renderWithI18n(
    <MemoryRouter initialEntries={['/transactional-emails/customer_email_verification']}>
      <Routes>
        <Route path="/transactional-emails/:code" element={<EmailEditor />} />
      </Routes>
    </MemoryRouter>,
    { transactional_emails: en, core },
    { language: 'en' },
  );
  await screen.findByRole('heading', { level: 1, name: 'Customer e-mail verification' });
  await waitFor(() => expect(subjectField().value).toBe('Verify your e-mail'));
  return screen.getByLabelText(copy('editor.language')) as HTMLSelectElement;
}

async function chooseGerman(language: HTMLSelectElement): Promise<void> {
  fireEvent.change(language, { target: { value: 'de-DE' } });
  await screen.findByText(copy('editor.languageEmptyHint', { language: nameOf('de-DE') }));
}

describe('EmailEditor — a language with no saved text (#3779)', () => {
  it('opens empty, with the subject empty, and says the language has no text yet', async () => {
    const language = await open();
    expect(screen.queryByText(copy('editor.languageEmptyHint', { language: nameOf('en-US') }))).toBeNull();

    await chooseGerman(language);
    expect(language.value).toBe('de-DE');
    expect(subjectField().value).toBe('');
    expect(paneData.at(-1)).toEqual(empty);
    // Nothing reads as unsaved, and nothing has been written.
    expect(screen.queryByText(core['form.unsavedChanges.hint']!)).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it('mounts the canvas on the language’s own document, not on the one it switched away from', async () => {
    const language = await open();
    await chooseGerman(language);
    // The canvas takes its document when it mounts (under a new key) and ignores later ones, so the
    // key it mounted German under must carry German's empty document, not the English one.
    const germanKeys = [...mountedWith.keys()].filter((key) => key.includes('de-DE'));
    expect(germanKeys.length).toBeGreaterThan(0);
    expect(mountedWith.get(germanKeys.at(-1)!)).toEqual(empty);
    for (const key of germanKeys) expect(mountedWith.get(key)).not.toEqual(body('English body'));

    fireEvent.click(screen.getByRole('button', { name: copy('editor.copyFrom', { language: nameOf('en-US') }) }));
    await waitFor(() => expect(subjectField().value).toBe('Verify your e-mail'));
    // A copy replaces the document, so the canvas mounts again, on the copied one.
    const last = [...mountedWith.entries()].at(-1)!;
    expect(last[1]).toEqual(body('English body'));
  });

  it('stores nothing until the operator writes a subject and saves', async () => {
    const language = await open();
    await chooseGerman(language);

    fireEvent.click(screen.getByRole('button', { name: copy('editor.save') }));
    expect(await screen.findByText(copy('editor.subjectRequired'))).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  });

  it('copies the English subject and body onto the canvas on “Copy from English”, and saves them as German', async () => {
    const language = await open();
    await chooseGerman(language);

    fireEvent.click(screen.getByRole('button', { name: copy('editor.copyFrom', { language: nameOf('en-US') }) }));
    await waitFor(() => expect(subjectField().value).toBe('Verify your e-mail'));
    expect(paneData.at(-1)).toEqual(body('English body'));
    expect(get).toHaveBeenCalledWith('/api/v1/admin/transactional-emails/customer_email_verification?language=en-US');
    // Copying is an edit: still nothing stored.
    expect(put).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: copy('editor.save') }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const [path, sent] = put.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/api/v1/admin/transactional-emails/customer_email_verification/content?language=de-DE');
    expect(sent).toEqual({ subject: 'Verify your e-mail', content: body('English body') });
    // Once German is stored the hint and the copy button go.
    await waitFor(() =>
      expect(screen.queryByText(copy('editor.languageEmptyHint', { language: nameOf('de-DE') }))).toBeNull(),
    );
    expect(screen.queryByRole('button', { name: copy('editor.copyFrom', { language: nameOf('en-US') }) })).toBeNull();
  });

  it('lets the operator copy from another language that has text', async () => {
    const language = await open();
    await chooseGerman(language);

    await userEvent.click(screen.getByRole('button', { name: copy('editor.copyFromOther') }));
    await userEvent.click(await screen.findByRole('menuitem', { name: copy('editor.copyFrom', { language: nameOf('pl-PL') }) }));
    await waitFor(() => expect(subjectField().value).toBe('Potwierdź e-mail'));
    expect(paneData.at(-1)).toEqual(body('Polska treść'));
    expect(put).not.toHaveBeenCalled();
  });

  it('asks before a language switch throws away unsaved work in the new language, and keeps it on Stay', async () => {
    const language = await open();
    await chooseGerman(language);
    fireEvent.click(screen.getByRole('button', { name: 'edit-canvas' }));

    fireEvent.change(language, { target: { value: 'pl-PL' } });
    const dialog = await screen.findByRole('dialog', { name: core['form.unsavedChanges.title']! });
    fireEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.stay']! }));
    expect(language.value).toBe('de-DE');
    expect(JSON.stringify(paneData.at(-1))).toContain('"text":"Hallo"');
  });

  it('opens a language that has text on its own text, without the hint or the copy button', async () => {
    const language = await open();
    fireEvent.change(language, { target: { value: 'pl-PL' } });
    await waitFor(() => expect(subjectField().value).toBe('Potwierdź e-mail'));
    expect(paneData.at(-1)).toEqual(body('Polska treść'));
    expect(screen.queryByText(copy('editor.languageEmptyHint', { language: nameOf('pl-PL') }))).toBeNull();
    expect(screen.queryByRole('button', { name: copy('editor.copyFrom', { language: nameOf('en-US') }) })).toBeNull();
  });
});

describe('the copy strings ship in both languages (#3779)', () => {
  it.each(['editor.copyFrom', 'editor.copyFromOther', 'editor.copied'])('%s is translated', (key) => {
    expect(en[key]).toBeTruthy();
    expect(pl[key]).toBeTruthy();
    expect(pl[key]).not.toBe(en[key]);
  });

  it('keeps its placeholders', () => {
    expect(en['editor.copyFrom']).toContain('{language}');
    expect(pl['editor.copyFrom']).toContain('{language}');
    for (const bundle of [en, pl]) {
      expect(bundle['editor.copied']).toContain('{source}');
      expect(bundle['editor.copied']).toContain('{target}');
    }
  });
});
