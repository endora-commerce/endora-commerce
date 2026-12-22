import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { pickLocalizedEntry } from '@endora-commerce/admin-kit/lib';
import type { EmailEmbeds, EmailRenderEmbeds, PuckDataTree } from '@endora-commerce/email-components';
import {
  EmailEditorPane as SharedEmailEditorPane,
  previewNode,
  type EmailEditorPaneProps,
  type EmailEmbedCodeOption,
} from '@endora-commerce/page-builder-admin/email';
import { transactionalEmailsClient } from '../api/transactional-emails-client.js';

/**
 * Transactional-emails editor pane — loads TE blocks for embeds,
 * then delegates to the shared EmailEditorPane.
 */
export function EmailEditorPane(
  props: Omit<EmailEditorPaneProps, 'blockOptions' | 'embeds' | 'embedTrees' | 'builderContext'>,
): React.ReactElement {
  const [blockOptions, setBlockOptions] = useState<EmailEmbedCodeOption[]>([]);
  const [embeds, setEmbeds] = useState<EmailEmbeds>({ blocks: {}, templates: {} });
  /** Each block's stored per-language trees; the preview takes the edited language's. */
  const [blockContents, setBlockContents] = useState<Record<string, Record<string, PuckDataTree>>>({});

  useEffect(() => {
    let live = true;
    void (async (): Promise<void> => {
      const blockRes = await transactionalEmailsClient.listBlocks().catch(() => ({ items: [] }));
      if (!live) return;
      setBlockOptions(blockRes.items.map((b) => ({ label: `${b.name} (${b.code})`, value: b.code })));

      const blockPreviews: Record<string, ReactNode> = {};
      const contents: Record<string, Record<string, PuckDataTree>> = {};
      await Promise.all(
        blockRes.items.map(async (b) => {
          try {
            const detail = await transactionalEmailsClient.getBlock(b.id);
            contents[b.code] = detail.content;
            blockPreviews[b.code] = previewNode(detail.content);
          } catch {
            /* leave the code-only fallback */
          }
        }),
      );
      if (live) {
        setEmbeds({ blocks: blockPreviews, templates: {} });
        setBlockContents(contents);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const { previewLanguage } = props;
  const embedTrees = useMemo<EmailRenderEmbeds>(() => {
    const blocks: Record<string, PuckDataTree> = {};
    for (const [code, content] of Object.entries(blockContents)) {
      // Issue #2602 — the preview expands an embedded block in the e-mail's own
      // language: exact, primary, English, then any tree.
      const tree = pickLocalizedEntry(content, previewLanguage);
      if (tree) blocks[code] = tree;
    }
    return { blocks, templates: {} };
  }, [blockContents, previewLanguage]);

  return (
    <SharedEmailEditorPane
      {...props}
      builderContext="email"
      blockOptions={blockOptions}
      embeds={embeds}
      embedTrees={embedTrees}
    />
  );
}
