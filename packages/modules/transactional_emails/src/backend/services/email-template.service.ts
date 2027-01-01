/**
 * EmailTemplateService — feature 047 (US3). CRUD for reusable email-safe
 * templates. Same surface as EmailBlockService without an `active` flag.
 *
 * Every write runs as a Command (issue #2474, `../commands/email-template.commands.ts`);
 * the Command Bus records the write's one audit entry.
 */

import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CreateEmailTemplateRequest,
  type EmailTemplateDetail,
  type EmailTemplateSummary,
  type PatchEmailTemplateRequest,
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
import { EmailTemplate } from '../entities/email-template.entity.js';
import { EmailTemplateSalesChannel } from '../entities/email-template-sales-channel.entity.js';
import {
  makeCreateEmailTemplateCommand,
  makeDeleteEmailTemplateCommand,
  makePatchEmailTemplateCommand,
  makeSetEmailTemplateContentCommand,
} from '../commands/email-template.commands.js';

function validateTree(content: unknown, names: ReadonlySet<string>): void {
  const unknown = unknownEmailComponents(content, names);
  if (unknown.length > 0) {
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `Non-email-safe components: ${unknown.join(', ')}`);
  }
}

export class EmailTemplateService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `email_template.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** The block names saved content may hold; the first-party set when not composed. */
    private readonly emailSafeNames: EmailSafeNames = FIRST_PARTY_EMAIL_NAMES,
    /** Issue #1354 — asked before a save stores an asset id the template did not already hold. */
    private readonly assets?: EmailAssetVisibility,
    /**
     * Issue #3776 — every sales channel's content languages, read per call, as the e-mails read
     * them (#2457): the languages a template starts in and may be written in. None when not composed.
     */
    private readonly salesChannels?: () => Promise<ReadonlyArray<ChannelContentLanguages>>,
  ) {}

  private async channels(): Promise<ReadonlyArray<ChannelContentLanguages>> {
    return this.salesChannels ? this.salesChannels() : [];
  }

  /** The tags a template holding `stored` and linked to `salesChannelIds` may be written in. */
  private async editableLanguages(stored: readonly string[], salesChannelIds: readonly string[]): Promise<string[]> {
    return editableContentLanguages(stored, channelsInUse(await this.channels(), salesChannelIds));
  }

  private async channelIds(em: EntityManager, templateId: string): Promise<string[]> {
    const rows = await em.find(EmailTemplateSalesChannel, { templateId });
    return rows.map((r) => r.salesChannelId);
  }

  private async summary(em: EntityManager, t: EmailTemplate): Promise<EmailTemplateSummary> {
    const ids = await this.channelIds(em, t.id);
    return {
      id: t.id,
      code: t.code,
      name: t.name,
      isSystem: t.isSystem,
      scope: ids.length > 0 ? 'channel' : 'global',
      languages: t.languages,
      version: t.version,
    };
  }

  async list(salesChannelId?: string): Promise<EmailTemplateSummary[]> {
    const em = this.emFactory();
    const templates = await em.find(EmailTemplate, {}, { orderBy: { name: 'asc' } });
    const out: EmailTemplateSummary[] = [];
    for (const t of templates) {
      const s = await this.summary(em, t);
      if (salesChannelId && s.scope === 'channel') {
        const ids = await this.channelIds(em, t.id);
        if (!ids.includes(salesChannelId)) continue;
      }
      out.push(s);
    }
    return out;
  }

  private async loadOrThrow(em: EntityManager, id: string): Promise<EmailTemplate> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email template ${id} not found.`);
    const t = await em.findOne(EmailTemplate, { id });
    if (!t) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email template ${id} not found.`);
    return t;
  }

  async get(id: string): Promise<EmailTemplateDetail> {
    const em = this.emFactory();
    const t = await this.loadOrThrow(em, id);
    const ids = await this.channelIds(em, t.id);
    return {
      ...(await this.summary(em, t)),
      description: t.description,
      content: (t.content as { languages?: Record<string, PuckDataTree> }).languages ?? {},
      salesChannelIds: ids,
      editableLanguages: await this.editableLanguages(t.languages, ids),
    };
  }

  /** Runs `email_template.create`; a code already in use is refused and records nothing. */
  async create(req: CreateEmailTemplateRequest): Promise<EmailTemplateDetail> {
    // Issue #3776 — left out, the languages of the channels it can be used in.
    const channels = await this.channels();
    const languages = req.languages ?? initialContentLanguages(channelsInUse(channels, req.salesChannelIds ?? []), channels);
    const id = await this.commandBus.run(makeCreateEmailTemplateCommand({ ...req, languages }, randomUUID()));
    return this.get(id);
  }

  /** Runs `email_template.update`; a stale version is refused and records nothing. */
  async patch(id: string, req: PatchEmailTemplateRequest): Promise<EmailTemplateDetail> {
    await this.commandBus.run(makePatchEmailTemplateCommand(id, req));
    return this.get(id);
  }

  /**
   * Runs `email_template.set_content`. A tree holding a non-email-safe
   * component is refused before the Command opens a transaction.
   */
  async setContent(id: string, language: string, req: PutEmailBlockContentRequest): Promise<EmailTemplateDetail> {
    validateTree(req.content, this.emailSafeNames());
    await this.commandBus.run(
      makeSetEmailTemplateContentCommand(id, language, req, this.assets, (stored, linked) =>
        this.editableLanguages(stored, linked),
      ),
    );
    return this.get(id);
  }

  /** Runs `email_template.delete`; a system template is refused and records nothing. */
  async delete(id: string): Promise<void> {
    await this.commandBus.run(makeDeleteEmailTemplateCommand(id));
  }
}
