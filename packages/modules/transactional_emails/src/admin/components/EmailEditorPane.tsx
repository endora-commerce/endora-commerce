import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { EmailEmbedPreview } from '@endora-commerce/contracts';
import {
  walkBlockEmbeds,
  walkTemplateEmbeds,
  type EmailEmbeds,
  type EmailRenderEmbeds,
  type PuckDataTree,
} from '@endora-commerce/email-components';
import { contentLanguageName } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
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

/** Two tags of one language (`de-AT` and `de-DE`) are no difference worth a word on screen. */
function sameLanguage(a: string, b: string): boolean {
  return a.split('-', 1)[0]!.toLowerCase() === b.split('-', 1)[0]!.toLowerCase();
}

interface ShownElsewhere {
  readonly kind: 'block' | 'template';
  readonly code: string;
  readonly language: string;
}

/**
 * The embeds on the canvas — and in the embeds it holds — that the preview draws in another
 * language than the one chosen (issue #3776), in the order they are met.
 */
function shownElsewhere(data: unknown, picked: EmailEmbedPreview, chosen: string): ShownElsewhere[] {
  const out: ShownElsewhere[] = [];
  const seen = new Set<string>();
  const pending: unknown[] = [data];
  for (let tree = pending.shift(); tree; tree = pending.shift()) {
    for (const [kind, codes, byCode] of [
      ['block', walkBlockEmbeds(tree as PuckDataTree), picked.blocks],
      ['template', walkTemplateEmbeds(tree as PuckDataTree), picked.templates],
    ] as const) {
      for (const code of codes) {
        const key = `${kind}:${code}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const embed = byCode[code];
        if (!embed) continue;
        pending.push(embed.content);
        if (!sameLanguage(embed.language, chosen)) out.push({ kind, code, language: embed.language });
      }
    }
  }
  return out;
}

export type TransactionalEmailEditorPaneProps = Omit<
  EmailEditorPaneProps,
  'blockOptions' | 'templateOptions' | 'embeds' | 'embedTrees' | 'builderContext'
> & {
  /** The e-mail's first language: the send's safety net, so the preview has it too (issue #3776). */
  fallbackLanguage?: string | null;
};

/**
 * Transactional-emails editor pane — loads the e-mail blocks and templates for embeds,
 * then delegates to the shared EmailEditorPane.
 *
 * Issue #3776 — the preview draws each embed as the send does: the server picks it
 * (`GET …/embeds`), down to the embed's own first language with content, and the screen says
 * which embed on the canvas is shown in another language than the chosen one. Should the server
 * not answer, the trees stored for the chosen language stand in, as before.
 */
export function EmailEditorPane({ fallbackLanguage, ...props }: TransactionalEmailEditorPaneProps): React.ReactElement {
  const t = useTranslation('transactional_emails');
  const { language: adminLanguage } = useTranslationContext();
  const [blockOptions, setBlockOptions] = useState<EmailEmbedCodeOption[]>([]);
  const [templateOptions, setTemplateOptions] = useState<EmailEmbedCodeOption[]>([]);
  const [embeds, setEmbeds] = useState<EmailEmbeds>({ blocks: {}, templates: {} });
  /** Each block's and template's stored per-language trees; the preview takes the edited language's. */
  const [contents, setContents] = useState<StoredEmailEmbeds>({ blocks: {}, templates: {} });
  /** Each block's and template's name, by `kind:code`, for the language notice (issue #3776). */
  const [embedNames, setEmbedNames] = useState<ReadonlyMap<string, string>>(new Map());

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
      setEmbedNames(
        new Map([
          ...blockRes.items.map((item): [string, string] => [`block:${item.code}`, item.name]),
          ...templateRes.items.map((item): [string, string] => [`template:${item.code}`, item.name]),
        ]),
      );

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

  const { previewLanguage, salesChannelId } = props;
  const [picked, setPicked] = useState<EmailEmbedPreview | null>(null);
  useEffect(() => {
    setPicked(null);
    if (!previewLanguage) return undefined;
    let live = true;
    void (async (): Promise<void> => {
      try {
        const answer = await transactionalEmailsClient.previewEmbeds({
          salesChannelId: salesChannelId ?? undefined,
          language: previewLanguage,
          fallbackLanguage: fallbackLanguage ?? undefined,
        });
        if (live) setPicked(answer);
      } catch {
        /* the stored trees of the chosen language stand in */
      }
    })();
    return () => {
      live = false;
    };
  }, [previewLanguage, salesChannelId, fallbackLanguage]);

  const embedTrees = useMemo((): EmailRenderEmbeds => {
    if (!picked) return emailEmbedsIn(contents, previewLanguage);
    const trees = (byCode: EmailEmbedPreview['blocks']): Record<string, PuckDataTree> =>
      Object.fromEntries(Object.entries(byCode).map(([code, embed]) => [code, embed.content as PuckDataTree]));
    return { blocks: trees(picked.blocks), templates: trees(picked.templates) };
  }, [picked, contents, previewLanguage]);

  const elsewhere = picked && previewLanguage ? shownElsewhere(props.data, picked, previewLanguage) : [];

  return (
    <>
      {elsewhere.length > 0 ? (
        <Alert role="status" className="mb-3">
          <AlertDescription>
            <ul className="space-y-1">
              {elsewhere.map((embed) => (
                <li key={`${embed.kind}:${embed.code}`}>
                  {t('editor.embedShownIn', {
                    name: embedNames.get(`${embed.kind}:${embed.code}`) ?? embed.code,
                    shown: contentLanguageName(embed.language, adminLanguage),
                    chosen: contentLanguageName(previewLanguage!, adminLanguage),
                  })}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <SharedEmailEditorPane
        {...props}
        builderContext="email"
        blockOptions={blockOptions}
        templateOptions={templateOptions}
        embeds={embeds}
        embedTrees={embedTrees}
      />
    </>
  );
}
