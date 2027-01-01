import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { cleanup, waitFor } from '@testing-library/react';
import type { EmailRenderEmbeds } from '@endora-commerce/email-components';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #2602 — the transactional e-mail editor hands the shared pane the
 * trees of its embedded blocks in the language being edited
 * (`previewLanguage`), so the HTML preview expands an English e-mail's footer
 * block from its English tree rather than from the Polish one. English, then
 * any tree, stand in for a language the block was not written in.
 */

let lastEmbedTrees: EmailRenderEmbeds | null = null;
let lastTemplateOptions: unknown;

vi.mock('@endora-commerce/page-builder-admin/email', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-admin/email')>(
    '@endora-commerce/page-builder-admin/email',
  );
  function Probe({ embedTrees, templateOptions }: { embedTrees?: EmailRenderEmbeds; templateOptions?: unknown }): ReactElement {
    lastEmbedTrees = embedTrees ?? null;
    lastTemplateOptions = templateOptions;
    return <output data-testid="pane" />;
  }
  return { ...actual, EmailEditorPane: Probe, previewNode: (): null => null };
});

const PL = { root: { props: { marker: 'pl' } }, content: [] };
const EN = { root: { props: { marker: 'en' } }, content: [] };
const DE = { root: { props: { marker: 'de' } }, content: [] };

vi.mock('../../../../packages/modules/transactional_emails/src/admin/api/transactional-emails-client', () => ({
  transactionalEmailsClient: {
    listBlocks: vi.fn(async () => ({
      items: [
        { id: 'b1', code: 'footer', name: 'Footer' },
        { id: 'b2', code: 'polish_only', name: 'Polish only' },
      ],
    })),
    getBlock: vi.fn(async (id: string) =>
      id === 'b1'
        ? { id, code: 'footer', content: { 'pl-PL': PL, 'en-US': EN, 'de-DE': DE } }
        : { id, code: 'polish_only', content: { 'pl-PL': PL } },
    ),
    listTemplates: vi.fn(async () => ({ items: [{ id: 't1', code: 'layout', name: 'Shop layout' }] })),
    getTemplate: vi.fn(async (id: string) => ({ id, code: 'layout', content: { 'pl-PL': PL, 'en-US': EN } })),
  },
}));

const { EmailEditorPane } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/components/EmailEditorPane'
);

afterEach(() => {
  cleanup();
  lastEmbedTrees = null;
});

function markerOf(tree: unknown): unknown {
  return (tree as { root: { props: { marker: string } } } | undefined)?.root.props.marker;
}

async function embeddedIn(previewLanguage: string): Promise<{ footer: unknown; polishOnly: unknown }> {
  // Issue #3776 — the pane names an embed shown in another language, so it reads the bundle.
  renderWithI18n(
    <EmailEditorPane
      data={{ root: { props: {} }, content: [] }}
      onChange={() => undefined}
      editorKey="te2602"
      previewLanguage={previewLanguage}
    />,
    {},
  );
  await waitFor(() => expect(lastEmbedTrees?.blocks['footer']).toBeDefined());
  return {
    footer: markerOf(lastEmbedTrees!.blocks['footer']),
    polishOnly: markerOf(lastEmbedTrees!.blocks['polish_only']),
  };
}

describe('the transactional e-mail editor embeds blocks in the edited language (#2602)', () => {
  it.each([
    ['en-US', 'en'],
    ['de-DE', 'de'],
    ['pl-PL', 'pl'],
    ['fr-FR', 'en'],
  ])('a %s e-mail embeds the %s tree', async (previewLanguage, expected) => {
    const embedded = await embeddedIn(previewLanguage);
    expect(embedded.footer).toBe(expected);
    expect(embedded.polishOnly).toBe('pl');
  });

  it('offers the e-mail templates to embed, and previews one in the edited language (#3198)', async () => {
    await embeddedIn('pl-PL');
    expect(lastTemplateOptions).toEqual([{ label: 'Shop layout (layout)', value: 'layout' }]);
    expect(markerOf(lastEmbedTrees!.templates['layout'])).toBe('pl');
  });
});
