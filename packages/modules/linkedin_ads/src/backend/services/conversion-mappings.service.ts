import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  conversionRuleUrnFor,
  type CreateLinkedInConversionMapping,
  type LinkedInConversionMapping as LinkedInConversionMappingDto,
  type LinkedInStorefrontMapping,
  type LinkedInTriggerAction,
  type UpdateLinkedInConversionMapping,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { LinkedInConversionMapping } from '../entities/linkedin-conversion-mapping.entity.js';
import {
  makeCreateLinkedInConversionMappingCommand,
  makeDeleteLinkedInConversionMappingCommand,
  makeUpdateLinkedInConversionMappingCommand,
  type LinkedInConversionMappingCommandDeps,
} from '../commands/conversion-mapping.commands.js';

/**
 * CRUD + storefront resolution for LinkedIn conversion mappings (feature 063,
 * US3). Boundary validation lives in the Zod schemas at the route; this service
 * owns the reads. Its writes are Commands (issue #2474): the Command Bus runs
 * each one, under the optimistic-version guard, and records its one audit entry
 * in the write's own transaction.
 */
export class LinkedInConversionMappingsService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the mapping Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Fired after a committed create/update/delete so callers can invalidate caches. */
    private readonly onChange?: () => void,
  ) {}

  async list(): Promise<LinkedInConversionMappingDto[]> {
    const em = this.emFactory();
    const rows = await em.find(LinkedInConversionMapping, {}, { orderBy: { createdAt: 'asc' } });
    return rows.map((r) => this.toDto(r));
  }

  async get(id: string): Promise<LinkedInConversionMappingDto> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw this.notFound(id);
    const row = await em.findOne(LinkedInConversionMapping, { id });
    if (!row) throw this.notFound(id);
    return this.toDto(row);
  }

  /** Runs `linkedin_ads.conversion_mapping.created`. */
  async create(input: CreateLinkedInConversionMapping): Promise<LinkedInConversionMappingDto> {
    const row = await this.commandBus.run(
      makeCreateLinkedInConversionMappingCommand(
        {
          salesChannelId: input.salesChannelId ?? null,
          triggerAction: input.triggerAction,
          conversionId: input.conversionId,
          conversionRuleUrn: input.conversionRuleUrn ?? null,
          enabled: input.enabled ?? true,
        },
        randomUUID(),
      ),
    );
    this.onChange?.();
    return this.toDto(row);
  }

  /**
   * Runs `linkedin_ads.conversion_mapping.updated`. A malformed or unknown id
   * is refused (404) and a stale version (409); a refusal writes and records
   * nothing.
   */
  async update(
    id: string,
    input: UpdateLinkedInConversionMapping,
  ): Promise<LinkedInConversionMappingDto> {
    if (!isUuidShape(id)) throw this.notFound(id);
    const row = await this.commandBus.run(
      makeUpdateLinkedInConversionMappingCommand(this.commandDeps(), id, input),
    );
    this.onChange?.();
    return this.toDto(row);
  }

  /** Runs `linkedin_ads.conversion_mapping.deleted`. A malformed or unknown id is refused (404). */
  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) throw this.notFound(id);
    await this.commandBus.run(makeDeleteLinkedInConversionMappingCommand(this.commandDeps(), id));
    this.onChange?.();
  }

  /**
   * Enabled mappings applicable to a channel (channel-scoped OR all-channels),
   * in the storefront shape. A NULL `salesChannelId` means "every channel" by
   * explicit design, not by fail-open (Principle XII).
   */
  async loadForChannel(salesChannelId: string): Promise<LinkedInStorefrontMapping[]> {
    const rows = await this.findEnabledForChannel(salesChannelId);
    return rows.map((r) => ({
      triggerAction: r.triggerAction as LinkedInTriggerAction,
      conversionId: r.conversionId,
    }));
  }

  /**
   * Enabled mappings for one action on one channel, with the conversion rule
   * URN resolved — server-side delivery addresses a rule by URN, not by the
   * numeric id shown in Campaign Manager.
   */
  async loadRuleUrnsFor(
    salesChannelId: string,
    triggerAction: LinkedInTriggerAction,
  ): Promise<string[]> {
    const rows = await this.findEnabledForChannel(salesChannelId);
    return rows
      .filter((r) => r.triggerAction === triggerAction)
      .map((r) => r.conversionRuleUrn ?? conversionRuleUrnFor(r.conversionId));
  }

  private async findEnabledForChannel(
    salesChannelId: string,
  ): Promise<LinkedInConversionMapping[]> {
    const em = this.emFactory();
    return em.find(
      LinkedInConversionMapping,
      { enabled: true, $or: [{ salesChannelId: null }, { salesChannelId }] },
      { orderBy: { createdAt: 'asc' } },
    );
  }

  private commandDeps(): LinkedInConversionMappingCommandDeps {
    return {
      notFound: (id) => this.notFound(id),
      versionConflict: () =>
        new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Conversion mapping was modified concurrently.'),
    };
  }

  private notFound(id: string): HttpError {
    return new HttpError(404, ERROR_CODES.NOT_FOUND, `Conversion mapping not found: ${id}`);
  }

  private toDto(row: LinkedInConversionMapping): LinkedInConversionMappingDto {
    return {
      id: row.id,
      // `?? null` rather than a bare read: a freshly-created entity leaves an
      // omitted optional property undefined, and JSON.stringify would drop the
      // key entirely instead of sending the null the contract promises.
      salesChannelId: row.salesChannelId ?? null,
      triggerAction: row.triggerAction as LinkedInTriggerAction,
      conversionId: row.conversionId,
      conversionRuleUrn: row.conversionRuleUrn ?? null,
      enabled: row.enabled,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
