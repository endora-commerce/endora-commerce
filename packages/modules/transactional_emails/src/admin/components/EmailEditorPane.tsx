import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { pickLocalized } from '@endora-commerce/contracts';
import type { EmailEmbeds, EmailRenderEmbeds, PuckDataTree } from '@endora-commerce/email-components';
import {
  EmailEditorPane as SharedEmailEditorPane,
  previewNode,
  type EmailEditorPaneProps,
  type EmailEmbedCodeOption,
} from '@endora-commerce/page-builder-admin/email';
import { transactionalEmailsClient } from '../api/transactional-emails-client.js';

/**
 * Issue #2602 — a block's tree in the language being edited, in `pickLocalized`'s
 * order (the exact tag, the same primary language, English, then any tree), so the
 * preview expands an embedded block in the e-mail's own language.
 */
function pickLanguageTree(
  content: Record<string, PuckDataTree>,
  language: string | null | undefined,
): PuckDataTree | null {
  const present: Record<string, string> = {};
  for (const [tag, tree] of Object.entries(content)) {
    if (tree && typeof tree === 'object') present[tag] = tag;
  }
  const tag = pickLocalized(present, language);
  return tag ? content[tag]! : null;
}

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
      const tree = pickLanguageTree(content, previewLanguage);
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
