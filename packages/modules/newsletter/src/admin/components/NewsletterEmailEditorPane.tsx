import { useEffect, useMemo, useState, type ReactElement } from 'react';
import type { PuckDataTree } from '@endora-commerce/email-components';
import {
  EmailEditorPane,
  emailEmbedsIn,
  previewNode,
  type EmailEditorPaneProps,
  type StoredEmailEmbeds,
} from '@endora-commerce/page-builder-admin/email';
import { newsletterClient } from '../api/newsletter-client.js';

type Block = Awaited<ReturnType<typeof newsletterClient.listBlocks>>['items'][number];

/**
 * The e-mail editor of a newsletter: *Insert block* offers the e-mail blocks a newsletter embeds
 * when it is sent, the active ones, and the canvas and the preview draw them (issue #3711).
 */
export function NewsletterEmailEditorPane({
  ownCode,
  ...props
}: Omit<EmailEditorPaneProps, 'builderContext' | 'blockOptions' | 'templateOptions' | 'embeds' | 'embedTrees'> & {
  /** The code of the block being edited, which is not offered to itself. */
  ownCode?: string;
}): ReactElement {
  /** `null` until the list is read, and when it cannot be. */
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [stored, setStored] = useState<StoredEmailEmbeds>({ blocks: {}, templates: {} });

  useEffect(() => {
    let live = true;
    void (async (): Promise<void> => {
      try {
        const active = (await newsletterClient.listBlocks()).items.filter((block) => block.active);
        if (!live) return;
        setBlocks(active);
        // A block has one content for every language; one that cannot be read shows its code.
        const read = await Promise.allSettled(active.map((block) => newsletterClient.getBlock(block.id)));
        if (!live) return;
        const trees = read.flatMap((result) =>
          result.status === 'fulfilled' ? [[result.value.code, { default: result.value.content as PuckDataTree }] as const] : [],
        );
        setStored({ blocks: Object.fromEntries(trees), templates: {} });
      } catch {
        // The canvas works without the list: a block already embedded shows its code.
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const blockOptions = useMemo(
    () =>
      (blocks ?? [])
        .filter((block) => block.code !== ownCode)
        .map((block) => ({ label: `${block.name} (${block.code})`, value: block.code })),
    [blocks, ownCode],
  );
  const embeds = useMemo(
    () => ({
      blocks: Object.fromEntries(
        Object.entries(stored.blocks).map(([code, content]) => [code, previewNode(content, 'newsletter', stored)]),
      ),
      templates: {},
    }),
    [stored],
  );
  const embedTrees = useMemo(() => emailEmbedsIn(stored, props.previewLanguage), [stored, props.previewLanguage]);
  // Nothing to embed, so no block that would embed nothing.
  const offered = blocks === null || blockOptions.length > 0;

  return (
    <EmailEditorPane
      {...props}
      builderContext="newsletter"
      {...(offered ? { blockOptions } : {})}
      embeds={embeds}
      embedTrees={embedTrees}
    />
  );
}
