import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { EmailRenderEmbeds } from '@endora-commerce/email-components';

/**
 * Issue #3711 — *Insert block* in a newsletter offers what sending embeds: the active e-mail blocks
 * of the newsletter. With none to embed the pane is given no list, and does not offer the block.
 */
interface PaneProps {
  builderContext?: string;
  blockOptions?: unknown;
  templateOptions?: unknown;
  embeds?: { blocks: Record<string, unknown> };
  embedTrees?: EmailRenderEmbeds;
}
let pane: PaneProps = {};

vi.mock('@endora-commerce/page-builder-admin/email', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-admin/email')>(
    '@endora-commerce/page-builder-admin/email',
  );
  function Probe(props: PaneProps): ReactElement {
    pane = props;
    return <output data-testid="pane" />;
  }
  return { ...actual, EmailEditorPane: Probe };
});

const client = vi.hoisted(() => ({ listBlocks: vi.fn(), getBlock: vi.fn() }));
vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({ newsletterClient: client }));

const { NewsletterEmailEditorPane } = await import(
  '../../../../packages/modules/newsletter/src/admin/components/NewsletterEmailEditorPane'
);

const block = (id: string, active = true) => ({ id, code: `code_${id}`, name: `Name ${id}`, active, isSystem: false });
const tree = (id: string) => ({ root: { props: { marker: id } }, content: [] });

beforeEach(() => {
  client.listBlocks.mockResolvedValue({ items: [block('header'), block('old', false), block('footer')] });
  client.getBlock.mockImplementation(async (id: string) => ({ ...block(id), content: tree(id) }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  pane = {};
});

const open = (ownCode?: string) =>
  render(
    <NewsletterEmailEditorPane
      data={{ root: { props: {} }, content: [] }}
      onChange={() => undefined}
      editorKey="t3711"
      previewLanguage="pl-PL"
      {...(ownCode ? { ownCode } : {})}
    />,
  );

describe('the blocks a newsletter can embed (#3711)', () => {
  it('offers the active blocks and draws them in the canvas and in the preview', async () => {
    open();
    await waitFor(() => expect(Object.keys(pane.embedTrees?.blocks ?? {})).toHaveLength(2));
    expect(pane.blockOptions).toEqual([
      { label: 'Name header (code_header)', value: 'code_header' },
      { label: 'Name footer (code_footer)', value: 'code_footer' },
    ]);
    expect(pane.embedTrees!.blocks['code_footer']).toEqual(tree('footer'));
    expect(Object.keys(pane.embeds!.blocks)).toEqual(['code_header', 'code_footer']);
    expect(pane.builderContext).toBe('newsletter');
    // Sending embeds no e-mail template.
    expect(pane.templateOptions).toBeUndefined();
  });

  it('does not offer a block to itself', async () => {
    open('code_header');
    await waitFor(() => expect(pane.blockOptions).toEqual([{ label: 'Name footer (code_footer)', value: 'code_footer' }]));
  });

  it('does not offer Insert block when no block is active', async () => {
    client.listBlocks.mockResolvedValue({ items: [block('old', false)] });
    open();
    await waitFor(() => expect(pane.blockOptions).toBeUndefined());
    expect(client.getBlock).not.toHaveBeenCalled();
  });

  it('keeps a block whose content cannot be read, and draws the others', async () => {
    client.getBlock.mockImplementation(async (id: string) => {
      if (id === 'header') throw new Error('no answer');
      return { ...block(id), content: tree(id) };
    });
    open();
    await waitFor(() => expect(Object.keys(pane.embedTrees?.blocks ?? {})).toEqual(['code_footer']));
    expect(pane.blockOptions).toHaveLength(2);
  });

  it('opens the canvas when the list cannot be read', async () => {
    client.listBlocks.mockRejectedValue(new Error('no answer'));
    const { findByTestId } = open();
    expect(await findByTestId('pane')).toBeTruthy();
    expect(pane.blockOptions).toEqual([]);
  });
});
