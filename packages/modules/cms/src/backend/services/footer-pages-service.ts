import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CMS_STOREFRONT_CACHE_TAGS,
  ERROR_CODES,
  isUuidShape,
  type CmsFooterPageChoice,
  type CmsFooterPagesAdminRead,
  type PutCmsFooterPagesRequest,
} from '@endora-commerce/contracts';
import type { AuditState, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';

export const CMS_FOOTER_PAGES_UPDATE_ACTION = 'cms.footer_pages.update';
export const CMS_FOOTER_PAGES_OBJECT_TYPE = 'cms_footer_pages';

/** One channel's stored choice of page ids. */
export interface FooterPageIds {
  /** `null`: no choice, the storefront's default links. */
  support: string[] | null;
  legal: string[];
}

type StoredRow = { support_page_ids: string[] | null; legal_page_ids: string[]; version: number };

/** The channel's stored choice, or `null` when nothing is stored. */
export async function loadFooterPageIds(em: EntityManager, salesChannelId: string): Promise<FooterPageIds | null> {
  const row = await readRow(em, salesChannelId);
  return row ? { support: row.support_page_ids, legal: row.legal_page_ids } : null;
}

async function readRow(em: EntityManager, salesChannelId: string, lock = false): Promise<StoredRow | undefined> {
  const [row] = (await em.execute(
    `select support_page_ids, legal_page_ids, version from cms_footer_pages where sales_channel_id = ?${lock ? ' for update' : ''}`,
    [salesChannelId],
  )) as StoredRow[];
  return row;
}

export interface CmsFooterPagesServiceOptions {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  /** Asks the storefront to drop Data Cache entries by tag; absent, nothing is revalidated. */
  revalidateStorefront?: (tags: string[]) => Promise<void>;
}

/**
 * The CMS pages each sales channel's footer links to (issue #3044): one row per channel, written by
 * one audited Command under an optimistic lock. The storefront reads the choice with the published
 * page index and keeps it under that read's tag, which is dropped after the commit.
 */
export class CmsFooterPagesService {
  private logger: { warn: (obj: unknown, msg: string) => void } | undefined;

  constructor(private readonly options: CmsFooterPagesServiceOptions) {}

  /** Installed where `app.log` exists — the route registrar. */
  setLogger(logger: { warn: (obj: unknown, msg: string) => void }): void {
    this.logger = logger;
  }

  async read(salesChannelId: string): Promise<CmsFooterPagesAdminRead> {
    const em = this.options.emFactory();
    await this.assertChannelExists(em, salesChannelId);
    const row = await readRow(em, salesChannelId);
    const support = row?.support_page_ids ?? null;
    const legal = row?.legal_page_ids ?? [];
    const pages = await this.pagesById(em, salesChannelId, [...(support ?? []), ...legal]);
    const choices = (ids: string[]): CmsFooterPageChoice[] => ids.flatMap((id) => pages.get(id) ?? []);
    return {
      salesChannelId,
      support: support && choices(support),
      legal: choices(legal),
      version: row?.version ?? 0,
    };
  }

  async update(salesChannelId: string, input: PutCmsFooterPagesRequest): Promise<CmsFooterPagesAdminRead> {
    const em = this.options.emFactory();
    await this.assertChannelExists(em, salesChannelId);
    const { support, legal, expectedVersion } = input;
    const ids = [...(support ?? []), ...legal];
    const known = await this.pagesById(em, salesChannelId, ids);
    if (ids.some((id) => !known.has(id))) {
      throw new HttpError(404, ERROR_CODES.CMS_PAGE_NOT_FOUND, 'CMS Page not found.');
    }

    const changed = await this.options.commandBus.run<boolean>({
      action: CMS_FOOTER_PAGES_UPDATE_ACTION,
      objectType: CMS_FOOTER_PAGES_OBJECT_TYPE,
      objectId: salesChannelId,
      run: async ({ em: tx }) => {
        const row = await readRow(tx, salesChannelId, true);
        if (expectedVersion !== (row?.version ?? 0)) throw versionConflict();
        const before = row ? auditState({ support: row.support_page_ids, legal: row.legal_page_ids }, row.version) : null;

        // Saving the default over the default changes nothing.
        const wasDefault = !row || (row.support_page_ids === null && row.legal_page_ids.length === 0);
        if (support === null && legal.length === 0 && wasDefault) return { result: false, skipAudit: true };

        // Going back to the default keeps the row: its version still refuses a stale save.
        const version = (row?.version ?? 0) + 1;
        const values = [support && JSON.stringify(support), JSON.stringify(legal), version];
        if (row) {
          await tx.execute(
            `update cms_footer_pages set support_page_ids = ?::jsonb, legal_page_ids = ?::jsonb, version = ?, updated_at = now()
             where sales_channel_id = ?`,
            [...values, salesChannelId],
          );
        } else {
          // Of two first saves at once the later one inserts nothing, which is the conflict it is.
          const inserted = (await tx.execute(
            `insert into cms_footer_pages (support_page_ids, legal_page_ids, version, sales_channel_id)
             values (?::jsonb, ?::jsonb, ?, ?) on conflict do nothing returning version`,
            [...values, salesChannelId],
          )) as unknown[];
          if (inserted.length === 0) throw versionConflict();
        }
        return { result: true, before, after: auditState({ support, legal }, version) };
      },
    });

    if (changed) this.revalidateAfterCommit();
    return await this.read(salesChannelId);
  }

  private async pagesById(
    em: EntityManager,
    salesChannelId: string,
    ids: readonly string[],
  ): Promise<Map<string, CmsFooterPageChoice>> {
    if (ids.length === 0) return new Map();
    const rows = (await em.execute(
      `select p.id::text as id, p.name, p.status,
              (p.status = 'published' and p.active = true and cpsc.page_id is not null) as linked
       from cms_pages p
       left join cms_page_sales_channels cpsc on cpsc.page_id = p.id and cpsc.sales_channel_id = ?
       where p.id in (${ids.map(() => '?').join(', ')})`,
      [salesChannelId, ...ids],
    )) as CmsFooterPageChoice[];
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async assertChannelExists(em: EntityManager, salesChannelId: string): Promise<void> {
    // The kernel's own entity, the sanctioned access to its table (D-87).
    const channel = isUuidShape(salesChannelId)
      ? await em.findOne(SalesChannel, { id: salesChannelId }, { fields: ['id'] })
      : null;
    if (!channel) throw new HttpError(404, ERROR_CODES.UNKNOWN_SALES_CHANNEL, 'Sales channel not found.');
  }

  /** Not awaited: the save has answered, and a slow storefront is not the operator's wait. */
  private revalidateAfterCommit(): void {
    const revalidate = this.options.revalidateStorefront;
    if (!revalidate) return;
    void Promise.resolve()
      .then(() => revalidate([CMS_STOREFRONT_CACHE_TAGS.pageIndex]))
      .catch((err: unknown) => this.logger?.warn({ err }, '[cms-footer-pages] storefront revalidation failed'));
  }
}

function versionConflict(): HttpError {
  return new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The footer pages were updated concurrently.');
}

/** Ids of platform content and the version (`specs/conventions/audit-state.md`). */
function auditState({ support, legal }: FooterPageIds, version: number): AuditState {
  return { supportPageIds: support, legalPageIds: legal, version };
}
