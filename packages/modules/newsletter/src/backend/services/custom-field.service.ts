import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CreateNewsletterCustomFieldRequest,
  NewsletterCustomField as NewsletterCustomFieldDto,
  UpdateNewsletterCustomFieldRequest,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { NewsletterCustomField } from '../entities/newsletter-custom-field.entity.js';
import {
  makeCreateCustomFieldCommand,
  makeDeleteCustomFieldCommand,
  makeUpdateCustomFieldCommand,
} from '../commands/custom-field.commands.js';

/**
 * Newsletter custom-field definition CRUD (feature 048, US3). Every write runs
 * a Command on the Command Bus (issue #1395, Principle XIII), which records its
 * one audit entry.
 */
export class NewsletterCustomFieldService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: Pick<CommandBus, 'run'>,
  ) {}

  async list(): Promise<NewsletterCustomFieldDto[]> {
    const em = this.emFactory();
    const rows = await em.find(NewsletterCustomField, {}, { orderBy: { key: 'asc' } });
    return rows.map((f) => this.toDto(f));
  }

  async create(input: CreateNewsletterCustomFieldRequest): Promise<NewsletterCustomFieldDto> {
    return this.toDto(await this.commandBus.run(makeCreateCustomFieldCommand({ ...input, id: randomUUID() })));
  }

  async update(id: string, input: UpdateNewsletterCustomFieldRequest): Promise<NewsletterCustomFieldDto> {
    return this.toDto(await this.commandBus.run(makeUpdateCustomFieldCommand({ ...input, id })));
  }

  async remove(id: string): Promise<void> {
    await this.commandBus.run(makeDeleteCustomFieldCommand({ id }));
  }

  private toDto(f: NewsletterCustomField): NewsletterCustomFieldDto {
    return { id: f.id, key: f.key, label: f.label, type: f.type };
  }
}
