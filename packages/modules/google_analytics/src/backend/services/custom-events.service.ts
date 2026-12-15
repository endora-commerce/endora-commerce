import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type GaCustomEventCreate,
  type GaCustomEventUpdate,
  type GaCustomEventResponse,
  type GaCustomEventListQuery,
  type GaStorefrontCustomEvent,
  type GaTriggerAction,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { GaCustomEvent } from '../entities/ga-custom-event.entity.js';
import {
  makeCreateGaCustomEventCommand,
  makeDeleteGaCustomEventCommand,
  makeUpdateGaCustomEventCommand,
  type GaCustomEventCommandDeps,
} from '../commands/custom-event.commands.js';

/**
 * Sales-channel code ⇄ id port. Injected so the module stays isolated from the
 * sales_channels internals (Principle I).
 */
export interface GaChannelPort {
  idByCode(code: string): Promise<string | null>;
  codeById(id: string): Promise<string | null>;
}

/**
 * CRUD + storefront resolution for GA custom events (feature 049, US3).
 * Boundary validation (buttonId⇄action, static-field-set) is enforced by the
 * Zod schemas at the route; this service owns channel-code resolution and the
 * reads. Its writes are Commands (issue #2474): the Command Bus runs each one
 * and records its one audit entry in the write's own transaction.
 */
export class GaCustomEventsService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly channels: GaChannelPort,
    /** Issue #2474 — runs the custom event Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Fired after a committed create/update/delete so callers can invalidate caches. */
    private readonly onChange?: () => void,
  ) {}

  async list(query: GaCustomEventListQuery): Promise<GaCustomEventResponse[]> {
    const em = this.emFactory();
    const where: Record<string, unknown> = {};
    if (query.salesChannelCode !== undefined) {
      const id = await this.channels.idByCode(query.salesChannelCode);
      where['salesChannelId'] = id;
    }
    if (query.triggerAction !== undefined) {
      where['triggerAction'] = query.triggerAction;
    }
    const rows = await em.find(GaCustomEvent, where, { orderBy: { createdAt: 'asc' } });
    return Promise.all(rows.map((r) => this.toDto(r)));
  }

  async get(id: string): Promise<GaCustomEventResponse> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw this.notFound(id);
    const row = await em.findOne(GaCustomEvent, { id });
    if (!row) throw this.notFound(id);
    return this.toDto(row);
  }

  /** Runs `google_analytics.custom_event.created`. An unknown sales channel is refused (400) before it. */
  async create(input: GaCustomEventCreate): Promise<GaCustomEventResponse> {
    const salesChannelId =
      input.salesChannelCode === undefined ? null : await this.resolveChannelId(input.salesChannelCode);
    const row = await this.commandBus.run(
      makeCreateGaCustomEventCommand(
        {
          salesChannelId,
          eventName: input.eventName,
          triggerAction: input.triggerAction,
          buttonId: input.buttonId ?? null,
          enabled: input.enabled,
          fields: input.fields,
        },
        randomUUID(),
      ),
    );
    this.onChange?.();
    return this.toDto(row);
  }

  /**
   * Runs `google_analytics.custom_event.updated`. A malformed or unknown id is
   * refused (404), a stale version (409) and an unknown sales channel (400);
   * a refusal writes and records nothing.
   */
  async update(id: string, input: GaCustomEventUpdate): Promise<GaCustomEventResponse> {
    if (!isUuidShape(id)) throw this.notFound(id);
    const row = await this.commandBus.run(makeUpdateGaCustomEventCommand(this.commandDeps(), id, input));
    this.onChange?.();
    return this.toDto(row);
  }

  /** Runs `google_analytics.custom_event.deleted`. A malformed or unknown id is refused (404). */
  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) throw this.notFound(id);
    await this.commandBus.run(makeDeleteGaCustomEventCommand(this.commandDeps(), id));
    this.onChange?.();
  }

  /**
   * Enabled events applicable to a channel (channel-scoped OR all-channels),
   * mapped to the storefront shape. Used by GaConfigService.
   */
  async loadForChannel(salesChannelId: string): Promise<GaStorefrontCustomEvent[]> {
    const em = this.emFactory();
    const rows = await em.find(
      GaCustomEvent,
      { enabled: true, $or: [{ salesChannelId: null }, { salesChannelId }] },
      { orderBy: { createdAt: 'asc' } },
    );
    return rows.map((r) => ({
      eventName: r.eventName,
      triggerAction: r.triggerAction as GaTriggerAction,
      buttonId: r.buttonId,
      fields: r.fields.map((f) => ({ fieldKey: f.fieldKey, payloadKey: f.payloadKey ?? f.fieldKey })),
    }));
  }

  private commandDeps(): GaCustomEventCommandDeps {
    return {
      notFound: (id) => this.notFound(id),
      versionConflict: () =>
        new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Custom event was modified concurrently.'),
      resolveChannelId: (code) => this.resolveChannelId(code),
    };
  }

  private async resolveChannelId(code: string): Promise<string> {
    const id = await this.channels.idByCode(code);
    if (id === null) {
      throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `Unknown sales channel: ${code}`);
    }
    return id;
  }

  private notFound(id: string): HttpError {
    return new HttpError(404, ERROR_CODES.NOT_FOUND, `Custom event not found: ${id}`);
  }

  private async toDto(row: GaCustomEvent): Promise<GaCustomEventResponse> {
    const salesChannelCode =
      row.salesChannelId === null ? null : await this.channels.codeById(row.salesChannelId);
    return {
      id: row.id,
      salesChannelCode,
      eventName: row.eventName,
      triggerAction: row.triggerAction as GaTriggerAction,
      buttonId: row.buttonId ?? null,
      enabled: row.enabled,
      fields: row.fields ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      version: row.version,
    };
  }
}
