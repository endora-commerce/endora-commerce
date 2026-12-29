/**
 * EmbedResolver — feature 047 (R4), issue #2457. Resolves email block/template
 * embeds referenced in a content tree to their single-language Puck trees. A
 * channel-scoped row and the global one are asked in the order the e-mail's own
 * body is (`pickContentLanguage`): the reader's language across both, then
 * English, then the e-mail's first language. Used by the send + preview render
 * path.
 *
 * Issue #3776 — an embed none of those answer is rendered in its own first
 * language with content rather than left out, and the module's log says so; an
 * embed that still cannot be rendered is logged too, instead of vanishing.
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

/** A tree holding at least one block, at the top or in a zone. */
function hasContent(tree: PuckDataTree): boolean {
  const { content, zones } = tree as { content?: unknown; zones?: Record<string, unknown> };
  if (Array.isArray(content) && content.length > 0) return true;
  return Object.values(zones ?? {}).some((zone) => Array.isArray(zone) && zone.length > 0);
}

interface PickedTree {
  readonly tree: PuckDataTree;
  readonly language: string;
  /** Answered by the embed's own first language, after the e-mail's order found nothing. */
  readonly lastResort: boolean;
}

/**
 * The tree of the first candidate row, in the e-mail body's language order; failing that (issue
 * #3776), the first language with content of the first candidate holding one, in the order the
 * row lists its languages.
 */
function treeForLanguage(
  candidates: ReadonlyArray<{ content: unknown; languages?: readonly string[] }>,
  language: string,
  fallback?: string,
): PickedTree | null {
  const trees = candidates.map((candidate) => treesOf(candidate.content));
  const picked = pickContentLanguage(
    trees.map((byLanguage, index) => ({ scope: String(index), languages: Object.keys(byLanguage) })),
    language,
    fallback,
  );
  const tree = picked ? trees[Number(picked.scope)]?.[picked.language] : undefined;
  if (picked && tree) return { tree, language: picked.language, lastResort: false };
  for (const [index, byLanguage] of trees.entries()) {
    const listed = candidates[index]?.languages ?? [];
    const order = [...listed, ...Object.keys(byLanguage).filter((tag) => !listed.includes(tag))];
    for (const tag of order) {
      const own = byLanguage[tag];
      if (own && hasContent(own)) return { tree: own, language: tag, lastResort: true };
    }
  }
  return null;
}

/** Where the resolver reports an embed it could not render as asked; the module's logger. */
export interface EmbedResolverLog {
  warn(obj: object, msg: string): void;
}

/** An embed and the language it is drawn in. */
export interface PickedEmbed {
  readonly content: PuckDataTree;
  readonly language: string;
}

/** Every block and template, each picked as a send picks it (issue #3776, the admin preview). */
export interface PickedEmbeds {
  blocks: Record<string, PickedEmbed>;
  templates: Record<string, PickedEmbed>;
}

interface ResolveScope {
  salesChannelId: string | null;
  language: string;
  fallbackLanguage?: string;
}

export class EmbedResolver {
  constructor(private readonly log?: EmbedResolverLog) {}

  async resolve(em: EntityManager, rootTree: PuckDataTree, opts: ResolveScope): Promise<ResolvedEmbeds> {
    const blocks: Record<string, PuckDataTree> = {};
    const templates: Record<string, PuckDataTree> = {};
    // Issue #3776 — what this render could not draw as asked, logged once at the end.
    const renderedInOwnLanguage: Array<{ embed: 'block' | 'template'; code: string; language: string }> = [];
    const notRendered: Array<{ embed: 'block' | 'template'; code: string }> = [];
    const take = (embed: 'block' | 'template', code: string, picked: PickedTree | null): PuckDataTree | null => {
      if (!picked) {
        notRendered.push({ embed, code });
        return null;
      }
      if (picked.lastResort) renderedInOwnLanguage.push({ embed, code, language: picked.language });
      return picked.tree;
    };

    // A template usually holds the header and the footer block, so an embed's own embeds are
    // resolved too (#3198). Each code is read once, which also ends a circle.
    const asked = { blocks: new Set<string>(), templates: new Set<string>() };
    const pending: PuckDataTree[] = [rootTree];
    for (let tree = pending.shift(); tree; tree = pending.shift()) {
      for (const code of walkBlockEmbeds(tree)) {
        if (asked.blocks.has(code)) continue;
        asked.blocks.add(code);
        const candidates = await this.blocksFor(em, code, opts.salesChannelId);
        const found = take('block', code, treeForLanguage(candidates, opts.language, opts.fallbackLanguage));
        if (!found) continue;
        blocks[code] = found;
        pending.push(found);
      }
      for (const code of walkTemplateEmbeds(tree)) {
        if (asked.templates.has(code)) continue;
        asked.templates.add(code);
        const candidates = await this.templatesFor(em, code, opts.salesChannelId);
        const found = take('template', code, treeForLanguage(candidates, opts.language, opts.fallbackLanguage));
        if (!found) continue;
        templates[code] = found;
        pending.push(found);
      }
    }
    // One line per render, keyed by the codes and the language only: nothing about the recipient.
    if (renderedInOwnLanguage.length > 0 || notRendered.length > 0) {
      this.log?.warn(
        {
          requestedLanguage: opts.language,
          fallbackLanguage: opts.fallbackLanguage ?? null,
          renderedInOwnLanguage,
          notRendered,
        },
        "e-mail blocks or templates had no content in the e-mail's language or in English: each listed was rendered in its own first language with content, or left out",
      );
    }
    return { blocks, templates };
  }

  /**
   * Every active block and every template by code, each picked in the order a send picks it —
   * the channel's row, then the global one — with the language it is drawn in (issue #3776).
   * What the admin preview draws, so it shows what the send would; it logs nothing, as it sends
   * nothing.
   */
  async resolveAll(em: EntityManager, opts: ResolveScope): Promise<PickedEmbeds> {
    const out: PickedEmbeds = { blocks: {}, templates: {} };
    const blockCodes = new Set((await em.find(EmailBlock, {})).map((block) => block.code));
    for (const code of [...blockCodes].sort()) {
      const picked = treeForLanguage(await this.blocksFor(em, code, opts.salesChannelId), opts.language, opts.fallbackLanguage);
      if (picked) out.blocks[code] = { content: picked.tree, language: picked.language };
    }
    const templateCodes = new Set((await em.find(EmailTemplate, {})).map((template) => template.code));
    for (const code of [...templateCodes].sort()) {
      const picked = treeForLanguage(
        await this.templatesFor(em, code, opts.salesChannelId),
        opts.language,
        opts.fallbackLanguage,
      );
      if (picked) out.templates[code] = { content: picked.tree, language: picked.language };
    }
    return out;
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
