import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { EmailEmbeds, PuckDataTree } from '@endora-commerce/email-components';
import {
  EmailEditorPane as SharedEmailEditorPane,
  emailEmbedsIn,
  previewNode,
  type EmailEditorPaneProps,
  type EmailEmbedCodeOption,
  type StoredEmailEmbeds,
} from '@endora-commerce/page-builder-admin/email';
import { transactionalEmailsClient } from '../api/transactional-emails-client.js';

/** The stored per-language trees of a block or a template, by its code. */
type TreesByCode = Record<string, Record<string, PuckDataTree>>;

const embedOption = (item: { name: string; code: string }): EmailEmbedCodeOption => ({
  label: `${item.name} (${item.code})`,
  value: item.code,
});

async function storedTrees(
  items: ReadonlyArray<{ id: string; code: string }>,
  read: (id: string) => Promise<{ content: Record<string, PuckDataTree> }>,
): Promise<TreesByCode> {
  const trees: TreesByCode = {};
  await Promise.all(
    items.map(async (item) => {
      try {
        trees[item.code] = (await read(item.id)).content;
      } catch {
        /* leave the code-only fallback */
      }
    }),
  );
  return trees;
}

function previewsOf(trees: TreesByCode, stored: StoredEmailEmbeds): Record<string, ReactNode> {
  return Object.fromEntries(
    Object.entries(trees).map(([code, content]) => [code, previewNode(content, 'email', stored)]),
  );
}

/**
 * Transactional-emails editor pane — loads the e-mail blocks and templates for embeds,
 * then delegates to the shared EmailEditorPane.
 */
export function EmailEditorPane(
  props: Omit<EmailEditorPaneProps, 'blockOptions' | 'templateOptions' | 'embeds' | 'embedTrees' | 'builderContext'>,
): React.ReactElement {
  const [blockOptions, setBlockOptions] = useState<EmailEmbedCodeOption[]>([]);
  const [templateOptions, setTemplateOptions] = useState<EmailEmbedCodeOption[]>([]);
  const [embeds, setEmbeds] = useState<EmailEmbeds>({ blocks: {}, templates: {} });
  /** Each block's and template's stored per-language trees; the preview takes the edited language's. */
  const [contents, setContents] = useState<StoredEmailEmbeds>({ blocks: {}, templates: {} });

  useEffect(() => {
    let live = true;
    void (async (): Promise<void> => {
      const [blockRes, templateRes] = await Promise.all([
        transactionalEmailsClient.listBlocks().catch(() => ({ items: [] })),
        transactionalEmailsClient.listTemplates().catch(() => ({ items: [] })),
      ]);
      if (!live) return;
      setBlockOptions(blockRes.items.map(embedOption));
      setTemplateOptions(templateRes.items.map(embedOption));

      const [blocks, templates] = await Promise.all([
        storedTrees(blockRes.items, transactionalEmailsClient.getBlock),
        storedTrees(templateRes.items, transactionalEmailsClient.getTemplate),
      ]);
      if (live) {
        const stored = { blocks, templates };
        setEmbeds({ blocks: previewsOf(blocks, stored), templates: previewsOf(templates, stored) });
        setContents(stored);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const { previewLanguage } = props;
  const embedTrees = useMemo(() => emailEmbedsIn(contents, previewLanguage), [contents, previewLanguage]);

  return (
    <SharedEmailEditorPane
      {...props}
      builderContext="email"
      blockOptions={blockOptions}
      templateOptions={templateOptions}
      embeds={embeds}
      embedTrees={embedTrees}
    />
  );
}
