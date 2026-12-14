import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CreateNewsletterTagRequest, NewsletterTag as NewsletterTagDto, UpdateNewsletterTagRequest } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { NewsletterTag } from '../entities/newsletter-tag.entity.js';
import { makeCreateTagCommand, makeDeleteTagCommand, makeUpdateTagCommand } from '../commands/tag.commands.js';

/**
 * Newsletter tag CRUD (feature 048, US3). Every write runs a Command on the
 * Command Bus (issue #1395, Principle XIII), which records its one audit entry.
 */
export class NewsletterTagService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: Pick<CommandBus, 'run'>,
  ) {}

  async list(): Promise<NewsletterTagDto[]> {
    const em = this.emFactory();
    const rows = await em.find(NewsletterTag, {}, { orderBy: { code: 'asc' } });
    return rows.map((t) => this.toDto(t));
  }

  async create(input: CreateNewsletterTagRequest): Promise<NewsletterTagDto> {
    return this.toDto(await this.commandBus.run(makeCreateTagCommand({ ...input, id: randomUUID() })));
  }

  async update(id: string, input: UpdateNewsletterTagRequest): Promise<NewsletterTagDto> {
    return this.toDto(await this.commandBus.run(makeUpdateTagCommand({ ...input, id })));
  }

  async remove(id: string): Promise<void> {
    await this.commandBus.run(makeDeleteTagCommand({ id }));
  }

  private toDto(t: NewsletterTag): NewsletterTagDto {
    return { id: t.id, code: t.code, name: t.name, description: t.description };
  }
}
