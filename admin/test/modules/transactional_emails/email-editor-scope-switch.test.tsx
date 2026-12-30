import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { withLocalStorage } from '../../helpers/with-local-storage';

/**
 * Issue #3829 — after a change of language or sales channel the canvas kept the previous text, and
 * an edit saved it under the language or channel just chosen.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, useAuth: () => ({ hasPermission: () => true }) };
});

type Doc = { root: { props: object }; content: Array<{ type: string; props: { id: string; text: string } }> };

const body = (text: string): Doc => ({
  root: { props: {} },
  content: [{ type: 'transactional_emails.EmailText', props: { id: 't1', text } }],
});
const textOf = (doc: Doc): string => doc.content[0]?.props.text ?? '';

/** As the real canvas does, it takes `data` when it mounts under a key and ignores a later one. */
function Canvas({ data, onChange }: { data: Doc; onChange: (next: Doc) => void }): ReactElement {
  const [own, setOwn] = useState(data);
  return (
    <input
      aria-label="canvas"
      value={textOf(own)}
      onChange={(event) => {
        const next = body(event.target.value);
        setOwn(next);
        onChange(next);
      }}
    />
  );
}

vi.mock('../../../../packages/modules/transactional_emails/src/admin/components/EmailEditorPane', () => ({
  EmailEditorPane: ({ editorKey, ...props }: { editorKey: string; data: Doc; onChange: (next: Doc) => void }) => (
    <Canvas key={editorKey} {...props} />
  ),
}));

const { EmailEditor } = await import('../../../../packages/modules/transactional_emails/src/admin/pages/EmailEditor');

const bundle = (pkg: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${pkg}/i18n/en.json`), 'utf8')) as Record<string, string>;
const en = bundle('transactional_emails');
const core = bundle('_i18n');

const RETAIL = '11111111-1111-4111-8111-111111111111';
const VIP = '22222222-2222-4222-8222-222222222222';
const EMAIL = '/api/v1/admin/transactional-emails/cart_approved';

/** The body each channel and language holds; a missing one falls back to the global body. */
const global: Record<string, string> = { 'en-US': 'English body', 'pl-PL': 'Polska treść', 'de-DE': 'Deutscher Text' };
let overrides: Record<string, string>;

function scopeOf(path: string): { language: string; channel: string | null } {
  const query = new URLSearchParams(path.split('?')[1] ?? '');
  return { language: query.get('language') ?? 'en-US', channel: query.get('salesChannelId') };
}

function detailFor(path: string) {
  const { language, channel } = scopeOf(path);
  const own = overrides[`${channel ?? 'global'}:${language}`];
  return {
    code: 'cart_approved',
    name: 'Cart approved',
    ownerModule: 'carts',
    group: null,
    description: null,
    active: true,
    languages: Object.keys(global),
    editableLanguages: Object.keys(global),
    contentLanguages: Object.keys(global),
    variables: [],
    scope: { salesChannelId: channel, language },
    effective: {
      subject: `Subject ${language}`,
      content: body(own ?? global[language]!),
      source: own ? (channel ? 'channel' : 'global') : 'default',
      version: null,
      language,
    },
    default: { subject: `Subject ${language}`, content: body(global[language]!) },
    hasGlobalOverride: false,
    hasChannelOverride: false,
    deactivatable: false,
    nonDeactivatableReason: null,
  };
}

/** Reads whose answer the test gives itself, by the language and channel they ask for. */
let held: Map<string, { answer: () => void; fail: (message: string) => void }>;
let hold: (path: string) => boolean;
let put: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  withLocalStorage();
  overrides = {};
  held = new Map();
  hold = () => false;
  vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/sales-channels')) {
      const items = [
        { id: RETAIL, code: 'retail', name: { 'en-US': 'Retail' } },
        { id: VIP, code: 'vip', name: { 'en-US': 'VIP' } },
      ];
      return Promise.resolve({ items, page: 1, pageSize: 100, total: 2 } as never);
    }
    if (!path.startsWith(EMAIL)) return Promise.resolve({ data: { items: [] } } as never);
    if (!hold(path)) return Promise.resolve({ data: detailFor(path) } as never);
    const { language, channel } = scopeOf(path);
    return new Promise((answer, fail) => {
      held.set(`${channel ?? 'global'}:${language}`, {
        answer: () => answer({ data: detailFor(path) } as never),
        fail: (message) => fail(new Error(message)),
      });
    });
  });
  put = vi.spyOn(apiClient, 'put').mockImplementation((path: string, sent: unknown) => {
    const { language, channel } = scopeOf(path);
    overrides[`${channel ?? 'global'}:${language}`] = textOf((sent as { content: Doc }).content);
    return Promise.resolve({ data: { ...detailFor(path).effective } } as never);
  });
  vi.spyOn(apiClient, 'delete').mockImplementation((path: string) => {
    const { language, channel } = scopeOf(path);
    delete overrides[`${channel ?? 'global'}:${language}`];
    return Promise.resolve({ data: detailFor(path).effective } as never);
  });
});

afterEach(() => vi.restoreAllMocks());

const canvas = (): HTMLInputElement => screen.getByLabelText('canvas') as HTMLInputElement;
const languagePicker = (): HTMLSelectElement => screen.getByLabelText(en['editor.language']!) as HTMLSelectElement;
const channelPicker = (): HTMLSelectElement => screen.getByLabelText(en['editor.scope']!) as HTMLSelectElement;
const subject = (): HTMLInputElement => document.getElementById('te-subject') as HTMLInputElement;
const button = (key: string): HTMLButtonElement => screen.getByRole('button', { name: en[key]! }) as HTMLButtonElement;
const choose = (picker: HTMLSelectElement, value: string): boolean => fireEvent.change(picker, { target: { value } });

async function open(): Promise<void> {
  renderWithI18n(
    <MemoryRouter initialEntries={['/transactional-emails/cart_approved']}>
      <Routes>
        <Route path="/transactional-emails/:code" element={<EmailEditor />} />
      </Routes>
    </MemoryRouter>,
    { transactional_emails: en, core },
    { language: 'en' },
  );
  await waitFor(() => expect(canvas().value).toBe('English body'));
  await screen.findByRole('option', { name: 'Retail' });
}

describe('EmailEditor — a change of language or channel (#3829)', () => {
  it('opens the canvas on the chosen language, and saves an edit of that text for that language', async () => {
    await open();
    choose(languagePicker(), 'pl-PL');
    await waitFor(() => expect(canvas().value).toBe('Polska treść'));
    fireEvent.change(canvas(), { target: { value: 'Polska treść, zmieniona' } });
    fireEvent.click(button('editor.save'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith(`${EMAIL}/content?language=pl-PL`, {
      subject: 'Subject pl-PL',
      content: body('Polska treść, zmieniona'),
    });
  });

  it('does not keep one channel’s text under another channel', async () => {
    overrides[`${RETAIL}:en-US`] = 'Retail only';
    await open();
    choose(channelPicker(), RETAIL);
    await waitFor(() => expect(canvas().value).toBe('Retail only'));
    choose(channelPicker(), VIP);
    await waitFor(() => expect(canvas().value).toBe('English body'));
  });

  it('shows, edits, saves and resets nothing until the chosen text has arrived', async () => {
    await open();
    hold = (path) => path.includes('pl-PL');
    choose(languagePicker(), 'pl-PL');

    expect(screen.queryByLabelText('canvas')).toBeNull();
    expect(screen.getByText(core['common.state.loading']!)).toBeTruthy();
    expect(subject().value).toBe('');
    expect(subject().disabled).toBe(true);
    expect(button('editor.save').disabled).toBe(true);
    expect(button('editor.reset').disabled).toBe(true);
    expect(screen.queryByText(en['source.default'] ?? 'Default content from the module')).toBeNull();

    held.get('global:pl-PL')!.answer();
    await waitFor(() => expect(canvas().value).toBe('Polska treść'));
    expect(button('editor.save').disabled).toBe(false);
    expect(put).not.toHaveBeenCalled();
  });

  it('keeps the last of two quick changes, whichever answer comes first', async () => {
    await open();
    hold = () => true;
    choose(languagePicker(), 'pl-PL');
    choose(languagePicker(), 'de-DE');
    held.get('global:de-DE')!.answer();
    await waitFor(() => expect(canvas().value).toBe('Deutscher Text'));
    held.get('global:pl-PL')!.answer();
    await new Promise((settled) => setTimeout(settled, 0));
    expect(languagePicker().value).toBe('de-DE');
    expect(canvas().value).toBe('Deutscher Text');
    expect(subject().value).toBe('Subject de-DE');
  });

  it('says why a read failed in place of the canvas, and reads again on Retry', async () => {
    await open();
    hold = (path) => path.includes('pl-PL');
    choose(languagePicker(), 'pl-PL');
    held.get('global:pl-PL')!.fail('The server did not answer.');
    expect(await screen.findByText('The server did not answer.')).toBeTruthy();
    expect(screen.queryByLabelText('canvas')).toBeNull();
    expect(button('editor.save').disabled).toBe(true);

    hold = () => false;
    fireEvent.click(screen.getByRole('button', { name: core['common.action.retry']! }));
    await waitFor(() => expect(canvas().value).toBe('Polska treść'));
    expect(screen.queryByText('The server did not answer.')).toBeNull();
  });

  it('puts the module’s text back on the canvas on Reset to default', async () => {
    await open();
    fireEvent.change(canvas(), { target: { value: 'Changed' } });
    fireEvent.click(button('editor.save'));
    await screen.findByText(en['editor.saved']!);
    expect(canvas().value).toBe('Changed');

    fireEvent.click(button('editor.reset'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en['editor.reset']! }));
    await screen.findByText(en['editor.resetDone']!);
    await waitFor(() => expect(canvas().value).toBe('English body'));
  });

  it('keeps what was typed while a save ran, as an unsaved change', async () => {
    await open();
    let stored = (): void => undefined;
    put.mockImplementation((path: string) => new Promise((done) => {
      stored = () => {
        overrides['global:en-US'] = 'First';
        done({ data: detailFor(path).effective } as never);
      };
    }));
    fireEvent.change(canvas(), { target: { value: 'First' } });
    fireEvent.click(button('editor.save'));
    fireEvent.change(canvas(), { target: { value: 'First and second' } });
    expect(languagePicker().disabled).toBe(true);
    stored();
    await screen.findByText(en['editor.saved']!);
    await waitFor(() => expect(languagePicker().disabled).toBe(false));
    expect(canvas().value).toBe('First and second');
    expect(screen.getByText(core['form.unsavedChanges.hint']!)).toBeTruthy();
  });

  it('asks before a change of channel throws away unsaved work', async () => {
    await open();
    fireEvent.change(canvas(), { target: { value: 'Not saved' } });
    choose(channelPicker(), RETAIL);
    const dialog = await screen.findByRole('dialog', { name: core['form.unsavedChanges.title']! });
    fireEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.stay']! }));
    expect(channelPicker().value).toBe('');
    expect(canvas().value).toBe('Not saved');
  });
});
