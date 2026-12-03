import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CmsBlockDetail,
  type CmsBlockSummary,
  type CreateCmsBlockRequest,
  type DuplicateCmsRecordRequest,
  type PatchCmsBlockRequest,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { AuditState, CommandBus } from '@endora-commerce/platform/commands';
import { walkAssetIds, walkUnknownComponents } from './content-tree-walker.js';
import { assertAssetsLinkable, type CmsAssetVisibility } from './linkable-assets.js';
import { assertAnchors } from './anchor-guard.js';
import { assertBlockCss } from './block-css-guard.js';
import type { CmsReferenceRegistry } from './cms-reference-registry.js';
import type { CmsContentInvalidator } from './cms-content-invalidator.js';
import { copyCandidate, copyName, copyPrefix, likeLiteral, pickCopyNumber } from './copy-naming.js';

type BlockRow = {
  id: string;
  name: string;
  code: string;
  active: boolean;
  description: string | null;
  content: { languages?: Record<string, unknown> };
  languages: string[];
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
};

const emptyContent = { languages: {} };

/**
 * The audit `objectType` of every Block write. One value, so the trail of one
 * block is one query whichever of the four actions wrote the row.
 */
const BLOCK_OBJECT_TYPE = 'cms_block';

/**
 * Every write below runs as a Command (Constitution XIII), the way
 * `CmsPageService`'s do: `CommandBus.run` opens the transaction, derives the
 * actor from the ambient TenantContext and records exactly one audit entry
 * beside the write, so a rolled-back write leaves no entry and a committed one
 * cannot skip it. The statements are raw SQL and stay so — what changed is the
 * EntityManager they run on, which is the Command's and no longer one this
 * service opened for itself.
 *
 * What stays **outside** the Command is what is not part of the write: the
 * reference refusal on delete (a read through `CmsReferenceRegistry`, which
 * holds its own manager), the content invalidation (Redis and the published
 * change, only meaningful once the row is committed) and the response read.
 */
export class CmsBlockService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * Required, with no un-audited fallback: an optional bus is a write path
     * whose absent form audits nothing, which is the defect this parameter
     * exists to remove.
     */
    private readonly commandBus: CommandBus,
    private readonly knownComponentNames: () => Iterable<string>,
    private readonly references: CmsReferenceRegistry,
    private readonly invalidator?: CmsContentInvalidator,
    /** Issue #544 — asked before a save stores an asset id the block did not already hold. */
    private readonly assets?: CmsAssetVisibility,
  ) {}

  /** What a block change reaches is `CmsContentInvalidator.blocksChanged`'s to say. */
  private async invalidateForBlockCodes(codes: Iterable<string>): Promise<void> {
    await this.invalidator?.blocksChanged(codes);
  }

  /**
   * What an audit entry keeps of a Block: the facts an operator sets, and not
   * the content tree — the same choice, for the same reason, as a Page's entry.
   * A tree is large and saved many times in one editing session; a content save
   * records which language changed and the version it produced.
   */
  private async auditState(em: EntityManager, row: BlockRow): Promise<NonNullable<AuditState>> {
    return {
      name: row.name,
      code: row.code,
      active: row.active,
      description: row.description,
      languages: row.languages,
      salesChannelIds: await this.channelIdsFor(row.id, em),
      version: row.version,
    };
  }

  async list(filters: { salesChannelId?: string } = {}): Promise<{
    data: CmsBlockSummary[];
    nextCursor: null;
  }> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (filters.salesChannelId) {
      params.push(filters.salesChannelId);
      where.push(
        `exists (
          select 1 from cms_block_sales_channels cbsc
          where cbsc.block_id = b.id and cbsc.sales_channel_id = ?
        )`,
      );
    }

    const rows = (await this.emFactory().execute(
      `select b.* from cms_blocks b
       ${where.length > 0 ? `where ${where.join(' and ')}` : ''}
       order by b.updated_at desc
       limit 50`,
      params,
    )) as BlockRow[];
    return { data: await Promise.all(rows.map((row) => this.toSummary(row))), nextCursor: null };
  }

  async create(input: CreateCmsBlockRequest): Promise<CmsBlockDetail> {
    const id = randomUUID();
    const now = new Date();
    await this.commandBus.run<void>({
      action: 'cms_block.create',
      objectType: BLOCK_OBJECT_TYPE,
      objectId: id,
      run: async ({ em: tx }) => {
        await this.assertCodeAvailable(tx, input.code, input.salesChannelIds);
        await tx.execute(
          `insert into cms_blocks
            (id, name, code, active, description, content, languages, version, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, 1, ?, ?)`,
          [
            id,
            input.name,
            input.code,
            input.active ?? true,
            input.description ?? null,
            JSON.stringify(emptyContent),
            JSON.stringify(input.languages),
            now,
            now,
          ],
        );
        await this.replaceChannelScope(tx, id, input.salesChannelIds, input.code);
        const created = await this.findRow(id, tx);
        return {
          result: undefined,
          before: null,
          after: created ? await this.auditState(tx, created) : null,
        };
      },
    });
    await this.invalidateForBlockCodes([input.code]);
    return this.get(id);
  }

  /**
   * Issue #1495 (UX audit CONTENT-13, DEC-17) — a copy of a block, as one
   * `cms_block.duplicate` Command audited against the **copy**: every
   * language's tree byte for byte, the languages, the description, `active` and
   * the channel set, under a new code and at version 1.
   * Its hook attachments are not copied: the copy would render beside the
   * original at once. A copied `active` is safe, since nothing embeds the new code.
   *
   * The code is the source's with the lowest free `-copy`, `-copy-2`, … suffix,
   * free meaning held by no block in any channel, so the answer does not depend
   * on the scope. The taken set is read under a transaction lock, so two
   * duplicates of one block get `-copy` and `-copy-2` rather than a conflict;
   * `assertCodeAvailable` still runs after the write and is the authority. The
   * content checks of a content save do not run: the tree is a stored row's
   * that already passed them.
   */
  async duplicate(sourceId: string, input: DuplicateCmsRecordRequest): Promise<CmsBlockDetail> {
    if (!isUuidShape(sourceId)) {
      throw new HttpError(404, ERROR_CODES.CMS_BLOCK_NOT_FOUND, 'CMS Block not found.');
    }
    const id = randomUUID();
    let code: string | null = null;
    await this.commandBus.run<void>({
      action: 'cms_block.duplicate',
      objectType: BLOCK_OBJECT_TYPE,
      objectId: id,
      run: async ({ em: tx }) => {
        await tx.execute("select pg_advisory_xact_lock(hashtext('cms_blocks.code'))");
        const source = await this.findRow(sourceId, tx);
        if (!source) throw new HttpError(404, ERROR_CODES.CMS_BLOCK_NOT_FOUND, 'CMS Block not found.');
        const n = pickCopyNumber([source.code], await this.takenCodes(tx, source.code));
        if (n === null) {
          throw new HttpError(
            409,
            ERROR_CODES.CMS_CODE_CONFLICT,
            `Could not allocate a free CMS Block code derived from "${source.code}".`,
          );
        }
        const channelIds = await this.channelIdsFor(sourceId, tx);
        const now = new Date();
        const copy: BlockRow = {
          ...source,
          id,
          name: copyName(source.name, input.name),
          code: copyCandidate(source.code, n),
          version: 1,
          created_at: now,
          updated_at: now,
        };
        await tx.execute(
          `insert into cms_blocks
            (id, name, code, active, description, content, languages, version, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, 1, ?, ?)`,
          [
            id,
            copy.name,
            copy.code,
            copy.active,
            copy.description,
            JSON.stringify({ languages: source.content.languages ?? {} }),
            JSON.stringify(copy.languages),
            now,
            now,
          ],
        );
        await this.replaceChannelScope(tx, id, channelIds, copy.code);
        await this.assertCodeAvailable(tx, copy.code, channelIds, id);
        code = copy.code;
        return {
          result: undefined,
          before: null,
          after: { ...(await this.auditState(tx, copy)), sourceBlockId: sourceId },
        };
      },
    });
    if (code) await this.invalidateForBlockCodes([code]);
    return this.get(id);
  }

  /** Every code a block holds, its own or a channel's, that a copy of `base` could collide with — one query. */
  private async takenCodes(em: EntityManager, base: string): Promise<Set<string>> {
    const pattern = `${likeLiteral(copyPrefix(base))}%`;
    const rows = (await em.execute(
      `select code as value from cms_blocks where code like ?
       union
       select code as value from cms_block_sales_channels where code like ?`,
      [pattern, pattern],
    )) as Array<{ value: string }>;
    return new Set(rows.map((row) => row.value));
  }

  async get(id: string): Promise<CmsBlockDetail> {
    const row = await this.findRow(id);
    if (!row) throw new HttpError(404, ERROR_CODES.CMS_BLOCK_NOT_FOUND, 'CMS Block not found.');
    return this.toDetail(row);
  }

  async patch(id: string, input: PatchCmsBlockRequest): Promise<CmsBlockDetail> {
    const codesToInvalidate = new Set<string>();
    await this.commandBus.run<void>({
      action: 'cms_block.update',
      objectType: BLOCK_OBJECT_TYPE,
      objectId: id,
      run: async ({ em: tx }) => {
        const row = await this.findRow(id, tx);
        if (!row) throw new HttpError(404, ERROR_CODES.CMS_BLOCK_NOT_FOUND, 'CMS Block not found.');
        this.assertVersion(row, input.version);
        codesToInvalidate.add(row.code);
        const before = await this.auditState(tx, row);

        const nextCode = input.code ?? row.code;
        const nextChannels = input.salesChannelIds ?? (await this.channelIdsFor(id, tx));
        if (input.code || input.salesChannelIds) {
          await this.assertCodeAvailable(tx, nextCode, nextChannels, id);
        }

        const sets: string[] = [];
        const params: unknown[] = [];
        const set = (sql: string, value: unknown) => {
          sets.push(sql);
          params.push(value);
        };
        if (input.name !== undefined) set('name = ?', input.name);
        if (input.code !== undefined) set('code = ?', input.code);
        if (input.active !== undefined) set('active = ?', input.active);
        if (input.description !== undefined) set('description = ?', input.description);
        if (input.languages !== undefined) set('languages = ?::jsonb', JSON.stringify(input.languages));

        if (sets.length > 0) {
          params.push(id);
          await tx.execute(
            `update cms_blocks
             set ${sets.join(', ')}, version = version + 1, updated_at = now()
             where id = ?`,
            params,
          );
        }
        const rescoped = Boolean(input.salesChannelIds || input.code);
        if (rescoped) {
          await this.replaceChannelScope(tx, id, nextChannels, nextCode);
        }
        codesToInvalidate.add(nextCode);

        // A patch that named no field wrote no row, so it leaves no entry: "no
        // write, no audit row" is the bus's own rule and `skipAudit` its spelling.
        if (sets.length === 0 && !rescoped) return { result: undefined, skipAudit: true };
        const updated = await this.findRow(id, tx);
        return {
          result: undefined,
          before,
          after: updated ? await this.auditState(tx, updated) : null,
        };
      },
    });
    await this.invalidateForBlockCodes(codesToInvalidate);
    return this.get(id);
  }

  async setContent(id: string, language: string, data: unknown, version: number): Promise<CmsBlockDetail> {
    let invalidatedCode: string | null = null;
    await this.commandBus.run<void>({
      action: 'cms_block.set_content',
      objectType: BLOCK_OBJECT_TYPE,
      objectId: id,
      run: async ({ em: tx }) => {
        const row = await this.findRow(id, tx);
        if (!row) throw new HttpError(404, ERROR_CODES.CMS_BLOCK_NOT_FOUND, 'CMS Block not found.');
        this.assertVersion(row, version);
        // One anchor names one place in this language's tree (feature 163, R-8).
        assertAnchors({ [language]: data });
        // Every block's custom CSS parses and loads nothing (feature 195, R-05).
        assertBlockCss({ [language]: data });
        await assertAssetsLinkable(this.assets, walkAssetIds(data), walkAssetIds(row.content));
        invalidatedCode = row.code;

        const unknown = walkUnknownComponents(data, new Set(this.knownComponentNames()));
        if (unknown.size > 0) {
          console.warn(
            `CMS block ${id} saved with unknown components: ${Array.from(unknown).join(', ')}`,
          );
        }
        const content = {
          languages: { ...(row.content.languages ?? {}), [language]: data },
        };
        const languages = row.languages.includes(language) ? row.languages : [...row.languages, language];
        await tx.execute(
          `update cms_blocks
           set content = ?::jsonb, languages = ?::jsonb, version = version + 1, updated_at = now()
           where id = ?`,
          [JSON.stringify(content), JSON.stringify(languages), id],
        );
        return {
          result: undefined,
          before: { language, version: row.version },
          after: { language, version: row.version + 1 },
        };
      },
    });
    if (invalidatedCode) await this.invalidateForBlockCodes([invalidatedCode]);
    return this.get(id);
  }

  async delete(id: string): Promise<void> {
    const row = await this.findRow(id);
    if (!row) throw new HttpError(404, ERROR_CODES.CMS_BLOCK_NOT_FOUND, 'CMS Block not found.');
    const refs = await this.references.findBlockReferences(row.id, row.code);
    if (refs.length > 0) {
      throw new HttpError(409, ERROR_CODES.CMS_REFERENCED, 'CMS Block is referenced.');
    }
    await this.commandBus.run<void>({
      action: 'cms_block.delete',
      objectType: BLOCK_OBJECT_TYPE,
      objectId: id,
      run: async ({ em }) => {
        // Read again on the Command's manager: the entry keeps what the row was
        // at the moment it went, and a block deleted since the check above
        // answers what it always answered.
        const current = await this.findRow(id, em);
        if (!current) throw new HttpError(404, ERROR_CODES.CMS_BLOCK_NOT_FOUND, 'CMS Block not found.');
        const before = await this.auditState(em, current);
        await em.execute('delete from cms_blocks where id = ?', [id]);
        return { result: undefined, before, after: null };
      },
    });
    await this.invalidateForBlockCodes([row.code]);
  }

  private async findRow(id: string, em = this.emFactory()): Promise<BlockRow | null> {
    // A malformed id names no row; PostgreSQL would answer it with a 500 (issue #781).
    if (!isUuidShape(id)) return null;
    const rows = (await em.execute('select * from cms_blocks where id = ?', [
      id,
    ])) as BlockRow[];
    return rows[0] ?? null;
  }

  private async assertCodeAvailable(
    em: EntityManager,
    code: string,
    salesChannelIds: string[],
    exceptBlockId?: string,
  ): Promise<void> {
    if (salesChannelIds.length === 0) return;
    const placeholders = salesChannelIds.map(() => '?').join(', ');
    const rows = (await em.execute(
      `select block_id from cms_block_sales_channels
       where code = ? and sales_channel_id in (${placeholders})
       ${exceptBlockId ? 'and block_id <> ?' : ''}
       limit 1`,
      exceptBlockId ? [code, ...salesChannelIds, exceptBlockId] : [code, ...salesChannelIds],
    )) as Array<{ block_id: string }>;
    if (rows.length > 0) {
      throw new HttpError(409, ERROR_CODES.CMS_CODE_CONFLICT, 'CMS Block code already exists.');
    }
  }

  private async replaceChannelScope(
    em: EntityManager,
    blockId: string,
    salesChannelIds: string[],
    code: string,
  ): Promise<void> {
    await em.execute('delete from cms_block_sales_channels where block_id = ?', [
      blockId,
    ]);
    for (const salesChannelId of salesChannelIds) {
      await em.execute(
        `insert into cms_block_sales_channels (block_id, sales_channel_id, code)
         values (?, ?, ?)`,
        [blockId, salesChannelId, code],
      );
    }
  }

  private async channelIdsFor(blockId: string, em = this.emFactory()): Promise<string[]> {
    const rows = (await em.execute(
      'select sales_channel_id::text as id from cms_block_sales_channels where block_id = ?',
      [blockId],
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  private assertVersion(row: BlockRow, version: number | undefined): void {
    if (version !== undefined && version !== row.version) {
      throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'CMS Block was updated concurrently.');
    }
  }

  private async toSummary(row: BlockRow): Promise<CmsBlockSummary> {
    return {
      id: row.id,
      name: row.name,
      code: row.code,
      active: row.active,
      description: row.description,
      salesChannelIds: await this.channelIdsFor(row.id),
      languages: row.languages,
      version: row.version,
      createdAt: this.iso(row.created_at),
      updatedAt: this.iso(row.updated_at),
    };
  }

  private async toDetail(row: BlockRow): Promise<CmsBlockDetail> {
    return {
      ...(await this.toSummary(row)),
      content: {
        languages: row.content.languages ?? {},
      },
    };
  }

  private iso(value: Date | string): string {
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  }
}
