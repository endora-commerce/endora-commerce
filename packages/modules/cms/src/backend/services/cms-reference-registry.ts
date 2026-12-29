import type { CmsReference, CmsExternalReferenceScanner } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { walkBlockEmbeds, walkTemplateEmbeds } from './content-tree-walker.js';

/**
 * Both shapes moved to `@endora-commerce/contracts` in feature 075's Phase P — `megamenu`
 * contributes a scanner, which makes the descriptor a boundary shape rather
 * than an internal. Re-exported here for the length of Phase P, which cuts no
 * consumer.
 */
export type { CmsReference, CmsExternalReferenceScanner };

export class CmsReferenceRegistry {
  private readonly externalScanners: CmsExternalReferenceScanner[] = [];

  constructor(private readonly emFactory: () => EntityManager) {}

  /**
   * Register an external scanner. Another module calls this from its own
   * `ctx.onBoot`, so the contribution passes through the lifecycle seams rather
   * than a composition root's back door. Idempotent across registrations of the
   * same scanner instance.
   */
  register(scanner: CmsExternalReferenceScanner): void {
    if (!this.externalScanners.includes(scanner)) {
      this.externalScanners.push(scanner);
    }
  }

  /** The contributing module of every registered scanner, in registration order. */
  externalOwners(): readonly string[] {
    return this.externalScanners.map((scanner) => scanner.ownerModuleId);
  }

  /** Issue #3044 — the channels whose footer lists the Page. The row a deleted channel left behind blocks nothing. */
  private async findFooters(pageId: string): Promise<CmsReference[]> {
    const em = this.emFactory();
    const listed = JSON.stringify([pageId]);
    const rows = (await em.execute(
      `select sales_channel_id::text as id from cms_footer_pages
       where support_page_ids @> ?::jsonb or legal_page_ids @> ?::jsonb`,
      [listed, listed],
    )) as Array<{ id: string }>;
    if (rows.length === 0) return [];
    // The kernel's own entity, the sanctioned access to its table (D-87).
    const channels = await em.find(
      SalesChannel,
      { id: { $in: rows.map(({ id }) => id) } },
      { fields: ['id', 'code'], orderBy: { code: 'asc' } },
    );
    return channels.map(({ id, code }) => ({ kind: 'cms_footer', entityId: id, label: code }));
  }

  /** Footers and modules that point at the Page with this id. */
  async findPageReferences(pageId: string): Promise<CmsReference[]> {
    const out: CmsReference[] = await this.findFooters(pageId);
    for (const scanner of this.externalScanners) {
      if (scanner.findPageReferences) {
        out.push(...(await scanner.findPageReferences(pageId)));
      }
    }
    return out;
  }

  /** Pages, Templates, Hooks, and external modules that reference the Block. */
  async findBlockReferences(blockIdOrCode: string, blockCode?: string): Promise<CmsReference[]> {
    // Backwards-compat: callers that supply only the code (the historical
    // shape) skip the external scanners that need an id.
    const code = blockCode ?? blockIdOrCode;
    const blockId = blockCode === undefined ? null : blockIdOrCode;
    const out: CmsReference[] = [];
    const em = this.emFactory();

    const pages = (await em.execute(
      `select id::text, name, content from cms_pages`,
    )) as Array<{ id: string; name: string; content: unknown }>;
    for (const row of pages) {
      if (walkBlockEmbeds(row.content).has(code)) {
        out.push({ kind: 'cms_page', entityId: row.id, label: row.name });
      }
    }

    const templates = (await em.execute(
      `select id::text, name, content from cms_templates`,
    )) as Array<{ id: string; name: string; content: unknown }>;
    for (const row of templates) {
      if (walkBlockEmbeds(row.content).has(code)) {
        out.push({ kind: 'cms_template', entityId: row.id, label: row.name });
      }
    }

    const hooks = (await em.execute(
      `select h.id::text, h.name
       from cms_hook_block_attachments a
       join cms_hooks h on h.id = a.hook_id
       join cms_blocks b on b.id = a.block_id
       where b.code = ?`,
      [code],
    )) as Array<{ id: string; name: string }>;
    for (const row of hooks) {
      out.push({ kind: 'cms_hook', entityId: row.id, label: row.name });
    }

    if (blockId) {
      for (const scanner of this.externalScanners) {
        if (scanner.findBlockReferences) {
          out.push(...(await scanner.findBlockReferences(blockId, code)));
        }
      }
    }

    return out;
  }

  /** Pages and Blocks that point at the Template with this code. */
  async findTemplateReferences(templateIdOrCode: string, templateCode?: string): Promise<CmsReference[]> {
    const code = templateCode ?? templateIdOrCode;
    const templateId = templateCode === undefined ? null : templateIdOrCode;
    const out: CmsReference[] = [];
    const em = this.emFactory();

    const pages = (await em.execute(
      `select id::text, name, content from cms_pages`,
    )) as Array<{ id: string; name: string; content: unknown }>;
    for (const row of pages) {
      if (walkTemplateEmbeds(row.content).has(code)) {
        out.push({ kind: 'cms_page', entityId: row.id, label: row.name });
      }
    }

    const blocks = (await em.execute(
      `select id::text, name, content from cms_blocks`,
    )) as Array<{ id: string; name: string; content: unknown }>;
    for (const row of blocks) {
      if (walkTemplateEmbeds(row.content).has(code)) {
        out.push({ kind: 'cms_block', entityId: row.id, label: row.name });
      }
    }

    if (templateId) {
      for (const scanner of this.externalScanners) {
        if (scanner.findTemplateReferences) {
          out.push(...(await scanner.findTemplateReferences(templateId, code)));
        }
      }
    }

    return out;
  }
}
