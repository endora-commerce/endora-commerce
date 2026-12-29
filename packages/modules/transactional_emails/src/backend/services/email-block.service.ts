/**
 * EmailBlockService — feature 047 (US3). CRUD for reusable email-safe blocks,
 * including per-channel scoping via the bridge table, optimistic concurrency,
 * email-safe validation, system-block protection, and a reference check on
 * delete (a block embedded by any email/block/template cannot be removed).
 *
 * Every write runs as a Command (issue #2474, `../commands/email-block.commands.ts`);
 * the Command Bus records the write's one audit entry.
 */

import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CreateEmailBlockRequest,
  type EmailBlockDetail,
  type EmailBlockSummary,
  type PatchEmailBlockRequest,
  type PutEmailBlockContentRequest,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import {
  FIRST_PARTY_EMAIL_NAMES,
  unknownEmailComponents,
  type EmailSafeNames,
} from './email-safe-components.js';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EmailAssetVisibility } from './linkable-assets.js';
import {
  channelsInUse,
  editableContentLanguages,
  initialContentLanguages,
  type ChannelContentLanguages,
} from './content-language.js';
import { EmailBlock } from '../entities/email-block.entity.js';
import { EmailBlockSalesChannel } from '../entities/email-block-sales-channel.entity.js';
import {
  makeCreateEmailBlockCommand,
  makeDeleteEmailBlockCommand,
  makePatchEmailBlockCommand,
  makeSetEmailBlockContentCommand,
} from '../commands/email-block.commands.js';

function validateTree(content: unknown, names: ReadonlySet<string>): void {
  const unknown = unknownEmailComponents(content, names);
  if (unknown.length > 0) {
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `Non-email-safe components: ${unknown.join(', ')}`);
  }
}

export class EmailBlockService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `email_block.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** The block names saved content may hold; the first-party set when not composed. */
    private readonly emailSafeNames: EmailSafeNames = FIRST_PARTY_EMAIL_NAMES,
    /** Issue #1354 — asked before a save stores an asset id the block did not already hold. */
    private readonly assets?: EmailAssetVisibility,
    /**
     * Issue #3776 — every sales channel's content languages, read per call, as the e-mails read
     * them (#2457): the languages a block starts in and may be written in. None when not composed.
     */
    private readonly salesChannels?: () => Promise<ReadonlyArray<ChannelContentLanguages>>,
  ) {}

  private async channels(): Promise<ReadonlyArray<ChannelContentLanguages>> {
    return this.salesChannels ? this.salesChannels() : [];
  }

  /** The tags a block holding `stored` and linked to `salesChannelIds` may be written in. */
  private async editableLanguages(stored: readonly string[], salesChannelIds: readonly string[]): Promise<string[]> {
    return editableContentLanguages(stored, channelsInUse(await this.channels(), salesChannelIds));
  }

  private async channelIds(em: EntityManager, blockId: string): Promise<string[]> {
    const rows = await em.find(EmailBlockSalesChannel, { blockId });
    return rows.map((r) => r.salesChannelId);
  }

  private async summary(em: EntityManager, b: EmailBlock): Promise<EmailBlockSummary> {
    const ids = await this.channelIds(em, b.id);
    return {
      id: b.id,
      code: b.code,
      name: b.name,
      active: b.active,
      isSystem: b.isSystem,
      scope: ids.length > 0 ? 'channel' : 'global',
      languages: b.languages,
      version: b.version,
    };
  }

  async list(salesChannelId?: string): Promise<EmailBlockSummary[]> {
    const em = this.emFactory();
    const blocks = await em.find(EmailBlock, {}, { orderBy: { name: 'asc' } });
    const out: EmailBlockSummary[] = [];
    for (const b of blocks) {
      const summary = await this.summary(em, b);
      if (salesChannelId && summary.scope === 'channel') {
        const ids = await this.channelIds(em, b.id);
        if (!ids.includes(salesChannelId)) continue;
      }
      out.push(summary);
    }
    return out;
  }

  private async loadOrThrow(em: EntityManager, id: string): Promise<EmailBlock> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email block ${id} not found.`);
    const b = await em.findOne(EmailBlock, { id });
    if (!b) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email block ${id} not found.`);
    return b;
  }

  async get(id: string): Promise<EmailBlockDetail> {
    const em = this.emFactory();
    const b = await this.loadOrThrow(em, id);
    const ids = await this.channelIds(em, b.id);
    return {
      ...(await this.summary(em, b)),
      description: b.description,
      content: (b.content as { languages?: Record<string, PuckDataTree> }).languages ?? {},
      salesChannelIds: ids,
      editableLanguages: await this.editableLanguages(b.languages, ids),
    };
  }

  /** Runs `email_block.create`; a code already in use is refused and records nothing. */
  async create(req: CreateEmailBlockRequest): Promise<EmailBlockDetail> {
    // Issue #3776 — left out, the languages of the channels it can be used in.
    const channels = await this.channels();
    const languages = req.languages ?? initialContentLanguages(channelsInUse(channels, req.salesChannelIds ?? []), channels);
    const id = await this.commandBus.run(makeCreateEmailBlockCommand({ ...req, languages }, randomUUID()));
    return this.get(id);
  }

  /** Runs `email_block.update`; a stale version is refused and records nothing. */
  async patch(id: string, req: PatchEmailBlockRequest): Promise<EmailBlockDetail> {
    await this.commandBus.run(makePatchEmailBlockCommand(id, req));
    return this.get(id);
  }

  /**
   * Runs `email_block.set_content`. A tree holding a non-email-safe component
   * is refused before the Command opens a transaction.
   */
  async setContent(id: string, language: string, req: PutEmailBlockContentRequest): Promise<EmailBlockDetail> {
    validateTree(req.content, this.emailSafeNames());
    await this.commandBus.run(
      makeSetEmailBlockContentCommand(id, language, req, this.assets, (stored, linked) =>
        this.editableLanguages(stored, linked),
      ),
    );
    return this.get(id);
  }

  /** Runs `email_block.delete`; a system block is refused and records nothing. */
  async delete(id: string): Promise<void> {
    await this.commandBus.run(makeDeleteEmailBlockCommand(id));
  }
}
