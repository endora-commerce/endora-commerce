import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { withLocalStorage } from '../../helpers/with-local-storage';
import { withViewportWidth } from '../../helpers/with-viewport-width';
import { BlockEditor } from '../../../../packages/modules/cms/src/admin/editors/BlockEditor';
import { PageEditor } from '../../../../packages/modules/cms/src/admin/editors/PageEditor';
import { TemplateEditor } from '../../../../packages/modules/cms/src/admin/editors/TemplateEditor';

/**
 * Issue #3829 — the draft of a language the operator took out of the scope moved to the first
 * language left, and Save stored it as that language's content. A draft now stays with its
 * language. Nothing of a record can be edited or stored before that record has been read.
 */

type Doc = { root: { props: object }; content: Array<{ type: string; props: { id: string; text: string } }> };
const body = (text: string): Doc => ({ root: { props: {} }, content: [{ type: 'cms.Heading', props: { id: 'h', text } }] });

/** As the real canvas does, it takes `data` when it mounts under a key and ignores a later one. */
function Canvas({ data, onChange }: { data: Doc | null; onChange: (next: Doc) => void }): ReactElement {
  const [text, setText] = useState(data?.content[0]?.props.text ?? '');
  return (
    <input
      aria-label="canvas"
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        onChange(body(event.target.value));
      }}
    />
  );
}
vi.mock('../../../../packages/modules/cms/src/admin/components/PageBuilderEditor', () => ({
  PageBuilderEditor: ({ contentKey, data, onChange }: { contentKey: string; data: Doc | null; onChange: (next: Doc) => void }) => (
    <Canvas key={contentKey} data={data} onChange={onChange} />
  ),
}));

const bundle = (pkg: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${pkg}/i18n/en.json`), 'utf8')) as Record<string, string>;
const cms = bundle('cms');
const core = bundle('_i18n');

const LANGUAGES = ['en-US', 'pl-PL'];
const channel = { id: 'channel-1', code: 'web', name: { 'en-US': 'Web store' }, active: true, defaultLanguage: 'en-US' };

type Stored = Record<string, unknown> & { id: string; languages: string[]; version: number; content: { languages: Record<string, Doc> } };
function record(id: string, text: string): Stored {
  return {
    id,
    name: `Record ${id}`,
    slug: id,
    code: id,
    status: 'draft',
    active: true,
    description: null,
    salesChannelIds: ['channel-1'],
    languages: LANGUAGES,
    version: 1,
    content: { languages: { 'en-US': body(`${text} English`), 'pl-PL': body(`${text} polska`) } },
  };
}

let records: Record<string, Stored>;
/** What each save stored, in order. */
let sent: Array<{ id: string; language: string; text: string }>;
let holdRead: ((path: string) => Promise<void> | null) | null;

const idIn = (path: string): string => /\/cms\/[a-z]+\/([^/?]+)/.exec(path)![1]!;

beforeEach(() => {
  withLocalStorage();
  withViewportWidth(1920);
  records = { one: record('one', 'First'), two: record('two', 'Second') };
  sent = [];
  holdRead = null;
  vi.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/admin/sales-channels?')) return { items: [channel], page: 1, pageSize: 100, total: 1 } as never;
    if (path.startsWith('/api/v1/admin/sales-channels/')) return { ...channel, languages: LANGUAGES } as never;
    if (path.endsWith('/reserved-segments')) return { data: { segments: [] } } as never;
    if (records[idIn(path)]) {
      await holdRead?.(path);
      return { data: records[idIn(path)] } as never;
    }
    throw new Error(`unstubbed read: ${path}`);
  });
  vi.spyOn(apiClient, 'patch').mockImplementation(async (path: string, patch: unknown) => {
    const id = idIn(path);
    records[id] = { ...records[id]!, ...(patch as object), version: records[id]!.version + 1 };
    return { data: records[id] } as never;
  });
  vi.spyOn(apiClient, 'put').mockImplementation(async (path: string, put: unknown) => {
    const id = idIn(path);
    const language = decodeURIComponent(path.split('/').at(-1)!);
    const { data } = put as { data: Doc };
    sent.push({ id, language, text: data.content[0]?.props.text ?? '' });
    records[id] = {
      ...records[id]!,
      version: records[id]!.version + 1,
      content: { languages: { ...records[id]!.content.languages, [language]: data } },
    };
    return { data: records[id] } as never;
  });
});

afterEach(() => vi.restoreAllMocks());

const canvas = (): HTMLInputElement => screen.getByLabelText('canvas') as HTMLInputElement;
const draw = (text: string): boolean => fireEvent.change(canvas(), { target: { value: text } });
const languageBox = (language: string): HTMLElement => screen.getByRole('checkbox', { name: new RegExp(`^${language}`) });
const save = (): HTMLElement => screen.getByRole('button', { name: cms['common.save']! });
const tab = (language: string): HTMLElement => screen.getByRole('tab', { name: new RegExp(language) });

const EDITORS: Array<[string, () => ReactElement, string]> = [
  ['PageEditor', () => <PageEditor />, '/cms/pages'],
  ['BlockEditor', () => <BlockEditor />, '/cms/blocks'],
  ['TemplateEditor', () => <TemplateEditor />, '/cms/templates'],
];

describe.each(EDITORS)('%s — a draft stays with its language and its record (#3829)', (_name, element, base) => {
  function open(id = 'one') {
    const router = createMemoryRouter([{ path: `${base}/:id`, element: element() }], { initialEntries: [`${base}/${id}`] });
    renderWithI18n(
      withSession(<RouterProvider router={router} />, {
        session: adminSession({ permissions: ['cms.read', 'cms.write', 'assets.read'] }),
        withRouter: false,
      } as never),
      { cms, core },
    );
    return router;
  }

  async function openOnPolish(): Promise<void> {
    open();
    await waitFor(() => expect(canvas().value).toBe('First English'));
    fireEvent.click(tab('pl-PL'));
    await waitFor(() => expect(canvas().value).toBe('First polska'));
  }

  it('does not carry the draft of an unticked language to the one left, and does not store it', async () => {
    await openOnPolish();
    draw('Szkic');
    fireEvent.click(languageBox('pl-PL'));
    await waitFor(() => expect(canvas().value).toBe('First English'));
    fireEvent.click(save());
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(sent).toEqual([{ id: 'one', language: 'en-US', text: 'First English' }]);
  });

  it('has the draft again when the language is ticked again', async () => {
    await openOnPolish();
    draw('Szkic');
    fireEvent.click(languageBox('pl-PL'));
    await waitFor(() => expect(canvas().value).toBe('First English'));
    fireEvent.click(languageBox('pl-PL'));
    fireEvent.click(tab('pl-PL'));
    await waitFor(() => expect(canvas().value).toBe('Szkic'));
    fireEvent.click(save());
    await waitFor(() => expect(sent).toContainEqual({ id: 'one', language: 'pl-PL', text: 'Szkic' }));
    expect(sent.filter((put) => put.language === 'en-US')).toEqual([]);
  });

  it('has the draft again even after a save without its language', async () => {
    await openOnPolish();
    draw('Szkic');
    fireEvent.click(languageBox('pl-PL'));
    await waitFor(() => expect(canvas().value).toBe('First English'));
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(languageBox('pl-PL'));
    fireEvent.click(tab('pl-PL'));
    await waitFor(() => expect(canvas().value).toBe('Szkic'));
  });

  it('stores each language’s own draft', async () => {
    await openOnPolish();
    draw('Szkic');
    fireEvent.click(tab('en-US'));
    await waitFor(() => expect(canvas().value).toBe('First English'));
    draw('Draft');
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toEqual([
      { id: 'one', language: 'en-US', text: 'Draft' },
      { id: 'one', language: 'pl-PL', text: 'Szkic' },
    ]);
  });

  it('shows and stores nothing of the record before until the next one has been read', async () => {
    const router = open('two');
    await waitFor(() => expect(canvas().value).toBe('Second English'));
    let arrive = (): void => undefined;
    holdRead = () => new Promise<void>((done) => (arrive = done));
    await act(() => router.navigate(`${base}/one`));
    expect(screen.queryByLabelText('canvas')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('button', { name: cms['common.publish']! })).toBeNull();
    expect(save()).toBeDisabled();
    await act(async () => arrive());
    await waitFor(() => expect(canvas().value).toBe('First English'));
    expect(save()).toBeEnabled();
  });

  it('says why a read failed, and reads again on Retry', async () => {
    holdRead = () => Promise.reject(new Error('The server did not answer.'));
    open();
    expect(await screen.findByText('The server did not answer.')).toBeInTheDocument();
    expect(screen.queryByLabelText('canvas')).toBeNull();
    expect(save()).toBeDisabled();
    holdRead = null;
    fireEvent.click(screen.getByRole('button', { name: core['common.action.retry']! }));
    await waitFor(() => expect(canvas().value).toBe('First English'));
    expect(screen.queryByText('The server did not answer.')).toBeNull();
  });

  it('keeps what was drawn while a save ran', async () => {
    open();
    await waitFor(() => expect(canvas().value).toBe('First English'));
    draw('One');
    fireEvent.click(save());
    draw('One and two');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(await screen.findByText(core['form.unsavedChanges.hint']!)).toBeInTheDocument();
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((put) => put.text)).toEqual(['One', 'One and two']);
  });
});
