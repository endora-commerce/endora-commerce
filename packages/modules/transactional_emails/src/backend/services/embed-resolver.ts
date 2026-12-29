/**
 * EmbedResolver — feature 047 (R4), issue #2457. Resolves email block/template
 * embeds referenced in a content tree to their single-language Puck trees. A
 * channel-scoped row and the global one are asked in the order the e-mail's own
 * body is (`pickContentLanguage`): the reader's language across both, then
 * English, then the e-mail's first language. Used by the send + preview render
 * path.
 */

import type { EntityManager } from '@mikro-orm/postgresql';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { walkBlockEmbeds, walkTemplateEmbeds } from '@endora-commerce/email-components/tree/walk-embeds';
import { EmailBlock } from '../entities/email-block.entity.js';
import { EmailTemplate } from '../entities/email-template.entity.js';
import { EmailBlockSalesChannel } from '../entities/email-block-sales-channel.entity.js';
import { EmailTemplateSalesChannel } from '../entities/email-template-sales-channel.entity.js';
import { pickContentLanguage } from './content-language.js';

export interface ResolvedEmbeds {
  blocks: Record<string, PuckDataTree>;
  templates: Record<string, PuckDataTree>;
}

function treesOf(content: unknown): Record<string, PuckDataTree> {
  if (!content || typeof content !== 'object') return {};
  const langs = (content as { languages?: Record<string, unknown> }).languages;
  if (!langs || typeof langs !== 'object') return {};
  const out: Record<string, PuckDataTree> = {};
  for (const [language, tree] of Object.entries(langs)) {
    if (tree && typeof tree === 'object') out[language] = tree as PuckDataTree;
  }
  return out;
}

/** The tree of the first candidate row, in the e-mail body's language order. */
function treeForLanguage(
  candidates: ReadonlyArray<{ content: unknown }>,
  language: string,
  fallback?: string,
): PuckDataTree | null {
  const trees = candidates.map((candidate) => treesOf(candidate.content));
  const picked = pickContentLanguage(
    trees.map((byLanguage, index) => ({ scope: String(index), languages: Object.keys(byLanguage) })),
    language,
    fallback,
  );
  return picked ? (trees[Number(picked.scope)]?.[picked.language] ?? null) : null;
}

export class EmbedResolver {
  async resolve(
    em: EntityManager,
    rootTree: PuckDataTree,
    opts: { salesChannelId: string | null; language: string; fallbackLanguage?: string },
  ): Promise<ResolvedEmbeds> {
    const blocks: Record<string, PuckDataTree> = {};
    const templates: Record<string, PuckDataTree> = {};

    // A template usually holds the header and the footer block, so an embed's own embeds are
    // resolved too (#3198). Each code is read once, which also ends a circle.
    const asked = { blocks: new Set<string>(), templates: new Set<string>() };
    const pending: PuckDataTree[] = [rootTree];
    for (let tree = pending.shift(); tree; tree = pending.shift()) {
      for (const code of walkBlockEmbeds(tree)) {
        if (asked.blocks.has(code)) continue;
        asked.blocks.add(code);
        const found = treeForLanguage(await this.blocksFor(em, code, opts.salesChannelId), opts.language, opts.fallbackLanguage);
        if (!found) continue;
        blocks[code] = found;
        pending.push(found);
      }
      for (const code of walkTemplateEmbeds(tree)) {
        if (asked.templates.has(code)) continue;
        asked.templates.add(code);
        const found = treeForLanguage(await this.templatesFor(em, code, opts.salesChannelId), opts.language, opts.fallbackLanguage);
        if (!found) continue;
        templates[code] = found;
        pending.push(found);
      }
    }
    return { blocks, templates };
  }

  /** The channel's block for the code, then the global one — each once. */
  private async blocksFor(em: EntityManager, code: string, salesChannelId: string | null): Promise<EmailBlock[]> {
    const out: EmailBlock[] = [];
    if (salesChannelId) {
      const bridge = await em.findOne(EmailBlockSalesChannel, { code, salesChannelId });
      if (bridge) {
        const scoped = await em.findOne(EmailBlock, { id: bridge.blockId });
        if (scoped) out.push(scoped);
      }
    }
    // Global block: a block with no bridge rows. Resolve by code, prefer active.
    const global = await em.findOne(EmailBlock, { code, active: true });
    if (global && !out.some((block) => block.id === global.id)) out.push(global);
    return out;
  }

  /** The channel's layout for the code, then the global one — each once. */
  private async templatesFor(em: EntityManager, code: string, salesChannelId: string | null): Promise<EmailTemplate[]> {
    const out: EmailTemplate[] = [];
    if (salesChannelId) {
      const bridge = await em.findOne(EmailTemplateSalesChannel, { code, salesChannelId });
      if (bridge) {
        const scoped = await em.findOne(EmailTemplate, { id: bridge.templateId });
        if (scoped) out.push(scoped);
      }
    }
    const global = await em.findOne(EmailTemplate, { code });
    if (global && !out.some((template) => template.id === global.id)) out.push(global);
    return out;
  }
}
