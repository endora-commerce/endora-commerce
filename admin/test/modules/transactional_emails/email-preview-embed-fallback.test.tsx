import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { cleanup, screen, waitFor } from '@testing-library/react';
import type { EmailRenderEmbeds } from '@endora-commerce/email-components';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3776 — the e-mail editor's preview draws each embedded block and template as the send
 * does: the server picks it, in the send's order, down to the block's own first language with
 * text. Where an embed on the canvas is shown in another language than the one chosen, the screen
 * says so, by name and in words.
 */

let lastEmbedTrees: EmailRenderEmbeds | null = null;

vi.mock('@endora-commerce/page-builder-admin/email', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-admin/email')>(
    '@endora-commerce/page-builder-admin/email',
  );
  function Probe({ embedTrees }: { embedTrees?: EmailRenderEmbeds }): ReactElement {
    lastEmbedTrees = embedTrees ?? null;
    return <output data-testid="pane" />;
  }
  return { ...actual, EmailEditorPane: Probe, previewNode: (): null => null };
});

const tree = (marker: string) => ({ root: { props: { marker } }, content: [] });

const previewEmbeds = vi.fn(async () => ({
  blocks: {
    footer: { content: tree('server-pl'), language: 'pl-PL' },
    header: { content: tree('server-de'), language: 'de-AT' },
    unused: { content: tree('server-en'), language: 'en-US' },
  },
  templates: { layout: { content: tree('layout-en'), language: 'en-US' } },
}));

vi.mock('../../../../packages/modules/transactional_emails/src/admin/api/transactional-emails-client', () => ({
  transactionalEmailsClient: {
    listBlocks: vi.fn(async () => ({
      items: [
        { id: 'b1', code: 'footer', name: 'Shop footer' },
        { id: 'b2', code: 'header', name: 'Shop header' },
        { id: 'b3', code: 'unused', name: 'Unused' },
      ],
    })),
    getBlock: vi.fn(async (id: string) => ({ id, content: { 'pl-PL': tree('client') } })),
    listTemplates: vi.fn(async () => ({ items: [{ id: 't1', code: 'layout', name: 'Shop layout' }] })),
    getTemplate: vi.fn(async (id: string) => ({ id, content: { 'en-US': tree('client') } })),
    previewEmbeds: (...args: unknown[]) => previewEmbeds(...(args as [])),
  },
}));

const { EmailEditorPane } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/components/EmailEditorPane'
);

function bundleOf(language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/transactional_emails/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}
const en = bundleOf('en');
const pl = bundleOf('pl');

afterEach(() => {
  cleanup();
  lastEmbedTrees = null;
  previewEmbeds.mockClear();
});

const canvas = {
  root: { props: {} },
  content: [
    { type: 'transactional_emails.EmailInsertBlock', props: { id: 'a', code: 'header' } },
    { type: 'transactional_emails.EmailInsertBlock', props: { id: 'b', code: 'footer' } },
    { type: 'transactional_emails.EmailInsertTemplate', props: { id: 'c', code: 'layout' } },
  ],
};

function open(previewLanguage: string): void {
  renderWithI18n(
    <EmailEditorPane
      data={canvas as never}
      onChange={() => undefined}
      editorKey="te3776"
      previewLanguage={previewLanguage}
      salesChannelId="channel-1"
      fallbackLanguage="en-US"
    />,
    { transactional_emails: en },
    { language: 'en' },
  );
}

const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });
const notice = (name: string, shown: string, chosen: string): string =>
  en['editor.embedShownIn']!.replace('{name}', name).replace('{shown}', names.of(shown)!).replace('{chosen}', names.of(chosen)!);

describe('the e-mail editor previews embeds as the send renders them (#3776)', () => {
  it('draws the trees the server picked, for the channel, the language and the e-mail’s safety net', async () => {
    open('de-DE');
    await waitFor(() => expect((lastEmbedTrees?.blocks['footer'] as { root: { props: { marker: string } } } | undefined)?.root.props.marker).toBe('server-pl'));
    expect(previewEmbeds).toHaveBeenCalledWith({ salesChannelId: 'channel-1', language: 'de-DE', fallbackLanguage: 'en-US' });
  });

  it('says which embed on the canvas is shown in another language, and only those', async () => {
    open('de-DE');
    expect(await screen.findByText(notice('Shop footer', 'pl-PL', 'de-DE'))).toBeTruthy();
    expect(screen.getByText(notice('Shop layout', 'en-US', 'de-DE'))).toBeTruthy();
    // German for a German e-mail, whatever the region: nothing to say.
    expect(screen.queryByText(/Shop header/)).toBeNull();
    // Not on the canvas.
    expect(screen.queryByText(/Unused/)).toBeNull();
  });

  it('ships the notice in both languages', () => {
    for (const bundle of [en, pl]) {
      for (const placeholder of ['{name}', '{shown}', '{chosen}']) expect(bundle['editor.embedShownIn']).toContain(placeholder);
    }
    expect(pl['editor.embedShownIn']).not.toBe(en['editor.embedShownIn']);
  });
});
