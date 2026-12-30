import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3829 — a stored campaign in English (United States) opened on an empty canvas: the canvas
 * took its document before the campaign had been read, and the first block added there replaced the
 * stored content at the next save.
 */
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, useAuth: () => ({ hasPermission: () => true }) };
});

type Doc = { root: { props: object }; content: Array<{ type: string; props: { id: string; text: string } }> };
const body = (text: string): Doc => ({ root: { props: {} }, content: [{ type: 'EmailText', props: { id: 't', text } }] });

/** As the real canvas does, it takes `data` when it mounts under a key and ignores a later one. */
function Canvas({ data, onChange }: { data: Doc; onChange: (next: Doc) => void }): ReactElement {
  const [text, setText] = useState(data.content[0]?.props.text ?? '');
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
vi.mock('@endora-commerce/page-builder-admin/email', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-admin/email')>(
    '@endora-commerce/page-builder-admin/email',
  );
  return {
    ...actual,
    EmailEditorPane: ({ editorKey, data, onChange }: { editorKey: string; data: Doc; onChange: (next: Doc) => void }) => (
      <Canvas key={editorKey} data={data} onChange={onChange} />
    ),
  };
});

const { newsletterClient } = await import('../../../../packages/modules/newsletter/src/admin/api/newsletter-client');
const { CampaignEditor } = await import('../../../../packages/modules/newsletter/src/admin/pages/CampaignEditor');

const bundle = (pkg: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(__dirname, `../../../../packages/modules/${pkg}/i18n/en.json`), 'utf8')) as Record<string, string>;
const core = bundle('_i18n');
const newsletter = bundle('newsletter');

const campaign = (id: string, language: string, text: string) => ({
  id,
  name: `Campaign ${id}`,
  language,
  subject: `Subject ${id}`,
  content: body(text),
  targetType: 'all',
  targetTagIds: [],
  salesChannelId: null,
  audienceByChannel: false,
  audienceByLanguage: false,
  status: 'draft',
  version: 2,
});
const stored: Record<string, ReturnType<typeof campaign>> = {
  english: campaign('english', 'en-US', 'Autumn sale'),
  other: campaign('other', 'en-US', 'Winter sale'),
};

let update: ReturnType<typeof vi.spyOn>;
let read: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.spyOn(newsletterClient, 'listTags').mockResolvedValue({ items: [] } as never);
  vi.spyOn(newsletterClient, 'listCustomFields').mockResolvedValue({ items: [] } as never);
  vi.spyOn(newsletterClient, 'listSubscribers').mockResolvedValue({ items: [] } as never);
  vi.spyOn(newsletterClient, 'getCampaignGroup').mockResolvedValue({ items: [] });
  read = vi.spyOn(newsletterClient, 'getCampaign').mockImplementation(async (id: string) => stored[id] as never);
  update = vi
    .spyOn(newsletterClient, 'updateCampaign')
    .mockImplementation(async (id: string, patch: unknown) => ({ ...stored[id], ...(patch as object), version: 3 }) as never);
});
afterEach(() => vi.restoreAllMocks());

const canvas = (): HTMLInputElement => screen.getByLabelText('canvas') as HTMLInputElement;
const save = (): HTMLElement => screen.getByRole('button', { name: core['common.action.save']! });

function open(id: string) {
  const router = createMemoryRouter([{ path: '/newsletter/campaigns/:id', element: <CampaignEditor /> }], {
    initialEntries: [`/newsletter/campaigns/${id}`],
  });
  renderWithI18n(<RouterProvider router={router} />, { core, newsletter });
  return router;
}

describe('CampaignEditor — the canvas opens on the stored campaign (#3829)', () => {
  it('shows an English campaign’s content, and a change of it is what a save stores', async () => {
    open('english');
    expect(screen.queryByLabelText('canvas')).toBeNull();
    expect(save()).toBeDisabled();
    await waitFor(() => expect(canvas().value).toBe('Autumn sale'));
    fireEvent.change(canvas(), { target: { value: 'Autumn sale, extended' } });
    fireEvent.click(save());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith('english', expect.objectContaining({ content: body('Autumn sale, extended') }));
  });

  it('shows nothing of the campaign before it', async () => {
    const router = open('other');
    await waitFor(() => expect(canvas().value).toBe('Winter sale'));
    await act(() => router.navigate('/newsletter/campaigns/english'));
    await waitFor(() => expect(canvas().value).toBe('Autumn sale'));
    await act(() => router.navigate('/newsletter/campaigns/new'));
    await waitFor(() => expect(canvas().value).toBe(''));
    expect(screen.queryByDisplayValue('Campaign english')).toBeNull();
    await act(() => router.navigate(-1));
    await waitFor(() => expect(canvas().value).toBe('Autumn sale'));
  });

  it('says why a read failed, and reads again on Retry', async () => {
    read.mockRejectedValueOnce(new Error('The server did not answer.') as never);
    open('english');
    expect(await screen.findByText('The server did not answer.')).toBeInTheDocument();
    expect(screen.queryByLabelText('canvas')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: core['common.action.retry']! }));
    await waitFor(() => expect(canvas().value).toBe('Autumn sale'));
  });
});
