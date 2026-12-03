import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  NEWSLETTER_STOREFRONT_CACHE_TAGS,
  type CreateNewsletterConsentDefinitionRequest,
  type LanguageReadPort,
  type MoveNewsletterConsentDefinitionRequest,
  type NewsletterConsentDefinition as NewsletterConsentDefinitionDto,
  type NewsletterConsentDefinitionListResponse,
  type UpdateNewsletterConsentDefinitionRequest,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import {
  makeCreateConsentDefinitionCommand,
  makeDeleteConsentDefinitionCommand,
  makeMoveConsentDefinitionCommand,
  makeUpdateConsentDefinitionCommand,
  type ConsentDefinitionCommandDeps,
} from '../commands/consent-definition.commands.js';
import { NEWSLETTER_CONSENT_MEMBER_TYPE } from './consent-catalog.service.js';

export interface NewsletterConsentDefinitionServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly membership: ConsentDefinitionCommandDeps['membership'];
  readonly languages: Pick<LanguageReadPort, 'list' | 'listActive' | 'getDefault'>;
  /** Whether a sales channel with this id exists (active or not). */
  readonly channelExists: (salesChannelId: string) => Promise<boolean>;
  /** Drop storefront cache entries by tag; best effort. */
  readonly revalidate: (tags: readonly string[]) => Promise<void>;
  readonly log?: { warn: (obj: unknown, msg?: string) => void };
}

/**
 * The Consents admin surface (`specs/196-newsletter-consents/`
 * `contracts/newsletter-consents.contract.md` §5): reads with their derived
 * members, and every write as one Command (`consent-definition.commands.ts`).
 *
 * Everything another module answers is resolved here, before the Command
 * opens its transaction — the platform's languages and whether the named
 * channels exist — the subscriber service's #1381 shape. After a committed
 * write the storefront's cached public read is dropped by tag (FR-005); that
 * is best effort and never fails the write.
 */
export class NewsletterConsentDefinitionService {
  constructor(private readonly deps: NewsletterConsentDefinitionServiceDeps) {}

  async list(): Promise<NewsletterConsentDefinitionListResponse> {
    const [rows, active, defaultLanguage] = await Promise.all([
      this.deps.emFactory().find(NewsletterConsentDefinition, {}),
      this.activeLanguages(),
      this.defaultLanguage(),
    ]);
    const ordered = [...rows].sort((a, b) => a.position - b.position || (a.code < b.code ? -1 : 1));
    return {
      items: await Promise.all(ordered.map((row) => this.toDto(row, active))),
      defaultLanguage,
      languages: active,
    };
  }

  async get(id: string): Promise<NewsletterConsentDefinitionDto> {
    const row = await this.load(id);
    return this.toDto(row, await this.activeLanguages());
  }

  async create(body: CreateNewsletterConsentDefinitionRequest): Promise<NewsletterConsentDefinitionDto> {
    await this.assertChannelsExist(body.salesChannelIds);
    const deps = await this.commandDeps();
    const created = await this.deps.commandBus.run(
      makeCreateConsentDefinitionCommand({ id: randomUUID(), ...body }, deps),
    );
    await this.afterWrite();
    return this.toDto(created, await this.activeLanguages());
  }

  async update(id: string, body: UpdateNewsletterConsentDefinitionRequest): Promise<NewsletterConsentDefinitionDto> {
    await this.assertChannelsExist(body.salesChannelIds);
    const deps = await this.commandDeps();
    const updated = await this.deps.commandBus.run(makeUpdateConsentDefinitionCommand({ id, ...body }, deps));
    await this.afterWrite();
    return this.toDto(updated, await this.activeLanguages());
  }

  async move(id: string, body: MoveNewsletterConsentDefinitionRequest): Promise<NewsletterConsentDefinitionListResponse> {
    await this.deps.commandBus.run(makeMoveConsentDefinitionCommand({ id, ...body }));
    await this.afterWrite();
    return this.list();
  }

  async delete(id: string): Promise<void> {
    const deps = await this.commandDeps();
    await this.deps.commandBus.run(makeDeleteConsentDefinitionCommand({ id }, deps));
    await this.afterWrite();
  }

  private async load(id: string): Promise<NewsletterConsentDefinition> {
    const row = isUuidShape(id)
      ? await this.deps.emFactory().findOne(NewsletterConsentDefinition, { id })
      : null;
    if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Consent not found.');
    return row;
  }

  private async toDto(row: NewsletterConsentDefinition, activeLanguages: readonly string[]): Promise<NewsletterConsentDefinitionDto> {
    const channels = await this.deps.membership.listChannelsForEntity(NEWSLETTER_CONSENT_MEMBER_TYPE, row.id);
    return {
      id: row.id,
      code: row.code,
      type: row.type,
      texts: row.texts,
      required: row.required,
      active: row.active,
      position: row.position,
      salesChannelIds: channels.map((channel) => channel.id).sort(),
      reviewed: Boolean(row.reviewedAt),
      // `Boolean`: the platform hydrates a null column as `undefined` (`forceUndefined`).
      granted: Boolean(row.firstGrantedAt),
      untranslatedLanguages: activeLanguages.filter((language) => row.texts[language] === undefined),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async activeLanguages(): Promise<string[]> {
    return (await this.deps.languages.listActive()).map((language) => language.code);
  }

  /** The platform default language. `null` only before the first seed, which no booted platform is. */
  private async defaultLanguage(): Promise<string> {
    const language = await this.deps.languages.getDefault();
    if (language === null) throw new Error('newsletter consents: the platform has no default language');
    return language.code;
  }

  private async commandDeps(): Promise<ConsentDefinitionCommandDeps> {
    const [defaultLanguage, known] = await Promise.all([this.defaultLanguage(), this.deps.languages.list()]);
    return {
      membership: this.deps.membership,
      defaultLanguage,
      knownLanguages: known.map((language) => language.code),
    };
  }

  /** A channel id that does not exist is refused before anything is written. */
  private async assertChannelsExist(salesChannelIds: readonly string[] | undefined): Promise<void> {
    if (salesChannelIds === undefined || salesChannelIds.length === 0) return;
    const unique = [...new Set(salesChannelIds)];
    const exists = await Promise.all(unique.map((id) => this.deps.channelExists(id)));
    if (exists.every(Boolean)) return;
    throw new HttpError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      'One or more of the sales channels do not exist. Reload and choose again.',
      [{ path: 'salesChannelIds', issue: 'unknown_channel' }],
    );
  }

  /** Committed: tell the storefront its cached public read is stale (FR-005). */
  private async afterWrite(): Promise<void> {
    try {
      await this.deps.revalidate([NEWSLETTER_STOREFRONT_CACHE_TAGS.consents]);
    } catch (err) {
      this.deps.log?.warn({ err }, '[newsletter] storefront consent revalidation failed; the cache expires on its own');
    }
  }
}
