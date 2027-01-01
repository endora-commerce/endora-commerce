import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CreateMetaCustomEventMapping,
  type MetaCustomEventMapping as MetaCustomEventMappingDto,
  type MetaStorefrontMapping,
  type MetaTriggerAction,
  type UpdateMetaCustomEventMapping,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { MetaCustomEventMapping } from '../entities/meta-custom-event-mapping.entity.js';
import {
  makeCreateMetaCustomEventMappingCommand,
  makeDeleteMetaCustomEventMappingCommand,
  makeUpdateMetaCustomEventMappingCommand,
  type MetaCustomEventMappingCommandDeps,
} from '../commands/custom-event-mapping.commands.js';

/**
 * CRUD + storefront resolution for Meta custom-event mappings (feature 064,
 * US4). Boundary validation lives in the Zod schemas at the route; this service
 * owns the reads. Its writes are Commands (issue #2474): the Command Bus runs
 * each one, under the optimistic-version guard, and records its one audit entry
 * in the write's own transaction.
 */
export class MetaCustomEventMappingsService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the mapping Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Fired after a committed create/update/delete so callers can invalidate caches. */
    private readonly onChange?: () => void,
  ) {}

  async list(): Promise<MetaCustomEventMappingDto[]> {
    const em = this.emFactory();
    const rows = await em.find(MetaCustomEventMapping, {}, { orderBy: { createdAt: 'asc' } });
    return rows.map((r) => this.toDto(r));
  }

  async get(id: string): Promise<MetaCustomEventMappingDto> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw this.notFound(id);
    const row = await em.findOne(MetaCustomEventMapping, { id });
    if (!row) throw this.notFound(id);
    return this.toDto(row);
  }

  /** Runs `meta_ads.custom_event.created`. */
  async create(input: CreateMetaCustomEventMapping): Promise<MetaCustomEventMappingDto> {
    const row = await this.commandBus.run(
      makeCreateMetaCustomEventMappingCommand(
        {
          salesChannelId: input.salesChannelId ?? null,
          triggerAction: input.triggerAction,
          eventName: input.eventName,
          enabled: input.enabled ?? true,
        },
        randomUUID(),
      ),
    );
    this.onChange?.();
    return this.toDto(row);
  }

  /**
   * Runs `meta_ads.custom_event.updated`. A malformed or unknown id is refused
   * (404) and a stale version (409); a refusal writes and records nothing.
   */
  async update(id: string, input: UpdateMetaCustomEventMapping): Promise<MetaCustomEventMappingDto> {
    if (!isUuidShape(id)) throw this.notFound(id);
    const row = await this.commandBus.run(
      makeUpdateMetaCustomEventMappingCommand(this.commandDeps(), id, input),
    );
    this.onChange?.();
    return this.toDto(row);
  }

  /** Runs `meta_ads.custom_event.deleted`. A malformed or unknown id is refused (404). */
  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) throw this.notFound(id);
    await this.commandBus.run(makeDeleteMetaCustomEventMappingCommand(this.commandDeps(), id));
    this.onChange?.();
  }

  /**
   * Enabled mappings applicable to a channel (channel-scoped OR all-channels).
   * A NULL `salesChannelId` means "every channel" by explicit design, not by
   * fail-open (Principle XII).
   */
  async loadForChannel(salesChannelId: string): Promise<MetaStorefrontMapping[]> {
    const em = this.emFactory();
    const rows = await em.find(
      MetaCustomEventMapping,
      { enabled: true, $or: [{ salesChannelId: null }, { salesChannelId }] },
      { orderBy: { createdAt: 'asc' } },
    );
    return rows.map((r) => ({
      triggerAction: r.triggerAction as MetaTriggerAction,
      eventName: r.eventName,
    }));
  }

  private commandDeps(): MetaCustomEventMappingCommandDeps {
    return {
      notFound: (id) => this.notFound(id),
      versionConflict: () =>
        new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Custom event mapping was modified concurrently.'),
    };
  }

  private notFound(id: string): HttpError {
    return new HttpError(404, ERROR_CODES.NOT_FOUND, `Custom event mapping not found: ${id}`);
  }

  private toDto(row: MetaCustomEventMapping): MetaCustomEventMappingDto {
    return {
      id: row.id,
      // `?? null` because a freshly-created entity leaves an omitted optional
      // property undefined, and JSON.stringify would drop the key entirely.
      salesChannelId: row.salesChannelId ?? null,
      triggerAction: row.triggerAction as MetaTriggerAction,
      eventName: row.eventName,
      enabled: row.enabled,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
