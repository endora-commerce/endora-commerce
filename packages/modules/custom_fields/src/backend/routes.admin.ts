import type { FastifyInstance } from 'fastify';
import {
  ERROR_CODES,
  createCustomFieldDefinitionSchema,
  customFieldOptionSchema,
  supportedEntityTypeSchema,
  updateCustomFieldDefinitionSchema,
  updateCustomFieldOptionSchema,
  type customFieldDefinitionListResponseSchema,
  type customFieldDefinitionSchema,
  type CustomFieldEntityTypeInfo,
  type CustomFieldEntityTypeListResponse,
  type SupportedEntityType,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CachedDefinition } from './services/custom-field-definitions-cache.js';
import {
  CustomFieldDefinitionError,
  type CustomFieldDefinitionService,
} from './services/custom-field-definition.service.js';
import {
  isEntityTypeServed,
  isSupportedEntityType,
  SUPPORTED_ENTITIES,
  type SupportedEntityMeta,
} from './services/custom-field-registry.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

export interface CustomFieldsAdminDeps {
  definitionService: CustomFieldDefinitionService;
  requireAdmin: RequireAdminFactory;
}

/** Map a service error to the HTTP envelope. */
function toHttp(err: unknown): never {
  if (err instanceof CustomFieldDefinitionError) {
    switch (err.code) {
      case 'not_found':
        throw new HttpError(404, ERROR_CODES.CUSTOM_FIELD_NOT_FOUND, err.message);
      case 'duplicate_key':
        throw new HttpError(409, ERROR_CODES.CUSTOM_FIELD_KEY_CONFLICT, err.message);
      // `specs/193-admin-form-extensions/` D-300.56, T137 (a) — a new customer or order field keyed `extensions`.
      case 'key_reserved':
        throw new HttpError(422, ERROR_CODES.CUSTOM_FIELD_KEY_RESERVED, err.message, {
          key: err.details?.['key'] ?? '',
          entityType: err.details?.['entityType'] ?? '',
        });
      // Feature 157 — each of the three a sentence of its own, naming what it
      // refuses (`details`), rather than one code's English message.
      case 'value_type_locked':
        throw new HttpError(409, ERROR_CODES.CUSTOM_FIELD_VALUE_TYPE_LOCKED, err.message, { ...err.details });
      case 'stored_values_exist':
        throw new HttpError(409, ERROR_CODES.CUSTOM_FIELD_STORED_VALUES_EXIST, err.message, { ...err.details });
      case 'option_in_use':
        throw new HttpError(409, ERROR_CODES.CUSTOM_FIELD_OPTION_IN_USE, err.message, { ...err.details });
      // Feature 162 — `details.code` names why the carry target was refused.
      case 'carry_incompatible':
        throw new HttpError(422, ERROR_CODES.CUSTOM_FIELD_CARRY_INCOMPATIBLE, err.message, { ...err.details });
      // Feature 172 — a value type the entity type does not offer
      // (`page_builder` off `product`): a malformed request, not a conflict.
      case 'value_type_unsupported':
        throw new HttpError(400, ERROR_CODES.CUSTOM_FIELD_DEFINITION_INVALID, err.message, {
          code: err.code,
          ...err.details,
        });
      // Feature 175 (research R-4) — the buyer-input and admin-access
      // invariants. `reason` is the contract's name for the refusal; `code`
      // carries the same token because it is the member the error envelope
      // reads to pick the translated sentence (`refusalToken`).
      case 'customer_input_unsupported':
      case 'customer_input_audience':
      case 'customer_input_value_type':
      case 'admin_access_required':
        throw new HttpError(422, ERROR_CODES.CUSTOM_FIELD_DEFINITION_INVALID, err.message, {
          code: err.code,
          reason: err.code,
          ...err.details,
        });
      // `specs/223-project-value-and-parties/` contracts/admin-api.md §1 — a
      // malformed request, refused at the member that asked for it.
      case 'web_address_unsupported':
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, err.message, [
          { path: 'webAddress', issue: err.message },
        ]);
      default:
        throw new HttpError(422, ERROR_CODES.CUSTOM_FIELD_DEFINITION_INVALID, err.message);
    }
  }
  throw err;
}

/**
 * Feature 061 — generic host-managed refusal. When an entity type's registry
 * entry declares `managedBy`, its definitions are mutated only through the
 * owning host module's own surface; the generic mutation routes refuse with
 * 409. Entity-agnostic: only the marker's presence is checked, never which
 * module manages.
 */
function assertNotHostManaged(entityType: string): void {
  const meta = isSupportedEntityType(entityType) ? SUPPORTED_ENTITIES[entityType] : undefined;
  if (meta?.managedBy) {
    throw new HttpError(
      409,
      ERROR_CODES.CUSTOM_FIELD_HOST_MANAGED,
      `Definitions for entity type "${entityType}" are managed by the "${meta.managedBy.moduleId}" module and cannot be modified here.`,
    );
  }
}

/**
 * Whether a stored definition is served: one of a type whose owner module is
 * not present is not — "off behaves as if never installed" covers what an
 * operator defined for the module's entity as well as the entity. The rows
 * stay, and are served again with the owner.
 */
function isDefinitionServed({ definition }: CachedDefinition): boolean {
  return isEntityTypeServed(definition.entityType);
}

/**
 * Refuse a definition mutation for a type whose owner module is not present.
 * The same code as the host-managed refusal: both say that this registry will
 * not change a definition whose entity type another module answers for.
 * Nothing is deleted while the owner is off — the definitions are restored
 * with it.
 */
function assertOwnerPresent(entityType: string): void {
  if (!isEntityTypeServed(entityType)) {
    throw new HttpError(
      409,
      ERROR_CODES.CUSTOM_FIELD_HOST_MANAGED,
      `Definitions for entity type "${entityType}" cannot be changed while the module that owns it is switched off.`,
    );
  }
}

/**
 * A definition as the answer serves it: the schema's own output, where `webAddress` is required.
 * The published `CustomFieldDefinitionDto` makes it optional for consumers
 * (`specs/223-project-value-and-parties/`), so typing the serializer with it would let an answer
 * omit the flag and still compile.
 */
type ServedDefinition = ReturnType<(typeof customFieldDefinitionSchema)['parse']>;
type ServedDefinitionList = ReturnType<(typeof customFieldDefinitionListResponseSchema)['parse']>;

/** The published `customFieldDefinitionSchema` (issue #599). */
function serialize({ definition, options }: CachedDefinition): ServedDefinition {
  return {
    id: definition.id,
    entityType: definition.entityType,
    key: definition.key,
    label: definition.label,
    labelDefault: definition.labelDefault,
    valueType: definition.valueType,
    required: definition.required,
    audience: definition.audience,
    sortOrder: definition.sortOrder,
    config: definition.config,
    listFilter: definition.listFilter,
    webAddress: definition.webAddress ?? false,
    // Feature 162 — a carry to a type whose owner module is off is not
    // offered; the row keeps it, and serves it again with the owner.
    carryTo: definition.carryTo.filter((target) => isEntityTypeServed(target)),
    // Feature 175 — read by the admin screens only (FR-009); no route acts on them.
    customerInput: [...(definition.customerInput ?? [])],
    adminAccess: definition.adminAccess ?? 'edit',
    options: options.map((o) => ({
      id: o.id,
      value: o.value,
      label: o.label,
      labelDefault: o.labelDefault,
      isDefault: o.isDefault,
      sortOrder: o.sortOrder,
    })),
    createdAt: definition.createdAt.toISOString(),
    updatedAt: definition.updatedAt.toISOString(),
  };
}

/**
 * Admin API for custom-field definitions + options (feature 055). All mutations
 * run through the service, which dispatches Commands (Principle XIII). Reads are
 * cached per entity type.
 */
export async function registerCustomFieldsAdminRoutes(
  app: FastifyInstance,
  deps: CustomFieldsAdminDeps,
): Promise<void> {
  const { definitionService, requireAdmin } = deps;

  /** Refuse mutating an existing definition whose entity type is host-managed (feature 061). */
  async function assertDefinitionNotHostManaged(id: string): Promise<void> {
    const def = await definitionService.getById(id);
    if (!def) return;
    assertNotHostManaged(def.definition.entityType);
    assertOwnerPresent(def.definition.entityType);
  }

  // Feature 061 T037 — supported entity types + host-managed metadata, so the
  // generic admin UI can render managed types read-only with a link to the
  // owning module's surface (no hard-coded entity list in the frontend).
  app.get(
    '/api/v1/admin/custom-fields/entity-types',
    { preHandler: requireAdmin('custom_fields:read') },
    async (): Promise<CustomFieldEntityTypeListResponse> => {
      const data: CustomFieldEntityTypeInfo[] = (
        Object.entries(SUPPORTED_ENTITIES) as Array<[SupportedEntityType, SupportedEntityMeta]>
      )
        // A type whose owner module is off is not offered (feature 143).
        .filter(([entityType]) => isEntityTypeServed(entityType))
        .map(([entityType, meta]) => ({
        entityType,
        labelKey: meta.labelKey,
        // Whether the type's definitions may be list filters (feature 157).
        listFilter: meta.listFilter === true,
        // The types its definitions may carry to, while their owner is present (feature 162).
        carryTargets: (meta.carryTargets ?? []).filter((target) => isEntityTypeServed(target)),
        // The buyer input surfaces its definitions may be opened on (feature 175).
        customerInputSurfaces: [...(meta.customerInputSurfaces ?? [])],
        ...(meta.managedBy
          ? {
              managedBy: {
                moduleId: meta.managedBy.moduleId,
                labelKey: meta.managedBy.labelKey,
                route: meta.managedBy.route,
              },
            }
          : {}),
      }));
      return { data };
    },
  );

  app.get<{ Querystring: { entityType?: string } }>(
    '/api/v1/admin/custom-fields/definitions',
    { preHandler: requireAdmin('custom_fields:read') },
    async (request): Promise<ServedDefinitionList> => {
      const raw = request.query.entityType;
      const entityType = raw ? supportedEntityTypeSchema.parse(raw) : undefined;
      const defs = await definitionService.listAll(entityType);
      return { data: defs.filter(isDefinitionServed).map(serialize) };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/custom-fields/definitions/:id',
    { preHandler: requireAdmin('custom_fields:read') },
    async (request): Promise<{ data: ServedDefinition }> => {
      const def = await definitionService.getById(request.params.id);
      // The same 404 for a definition whose type's owner module is off.
      if (!def || !isDefinitionServed(def)) {
        throw new HttpError(404, ERROR_CODES.CUSTOM_FIELD_NOT_FOUND, 'Custom field not found.');
      }
      return { data: serialize(def) };
    },
  );

  app.post(
    '/api/v1/admin/custom-fields/definitions',
    { preHandler: requireAdmin('custom_fields:write'), schema: { body: createCustomFieldDefinitionSchema } },
    async (request, reply): Promise<{ data: ServedDefinition }> => {
      const body = createCustomFieldDefinitionSchema.parse(request.body);
      assertNotHostManaged(body.entityType);
      assertOwnerPresent(body.entityType);
      try {
        const created = await definitionService.create(body);
        const def = await definitionService.getById(created.id);
        reply.status(201);
        return { data: serialize(def!) };
      } catch (err) {
        toHttp(err);
      }
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/custom-fields/definitions/:id',
    { preHandler: requireAdmin('custom_fields:write'), schema: { body: updateCustomFieldDefinitionSchema } },
    async (request): Promise<{ data: ServedDefinition }> => {
      const body = updateCustomFieldDefinitionSchema.parse(request.body);
      await assertDefinitionNotHostManaged(request.params.id);
      try {
        const updated = await definitionService.update(request.params.id, body);
        const def = await definitionService.getById(updated.id);
        return { data: serialize(def!) };
      } catch (err) {
        toHttp(err);
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/custom-fields/definitions/:id',
    { preHandler: requireAdmin('custom_fields:write') },
    async (request, reply) => {
      await assertDefinitionNotHostManaged(request.params.id);
      try {
        await definitionService.delete(request.params.id);
        reply.status(204);
        return null;
      } catch (err) {
        toHttp(err);
      }
    },
  );

  // ---- Option sub-routes (select / multiselect) ---------------------------

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/custom-fields/definitions/:id/options',
    { preHandler: requireAdmin('custom_fields:write'), schema: { body: customFieldOptionSchema } },
    async (request, reply) => {
      const body = customFieldOptionSchema.parse(request.body);
      await assertDefinitionNotHostManaged(request.params.id);
      try {
        const opt = await definitionService.createOption(request.params.id, body);
        reply.status(201);
        return { data: { id: opt.id, value: opt.value } };
      } catch (err) {
        toHttp(err);
      }
    },
  );

  app.patch<{ Params: { id: string; optionId: string } }>(
    '/api/v1/admin/custom-fields/definitions/:id/options/:optionId',
    // Feature 157 — the patch schema carries no create defaults, so a relabel
    // does not reset the option's default flag, position or translations.
    { preHandler: requireAdmin('custom_fields:write'), schema: { body: updateCustomFieldOptionSchema } },
    async (request) => {
      const body = updateCustomFieldOptionSchema.parse(request.body);
      await assertDefinitionNotHostManaged(request.params.id);
      try {
        const opt = await definitionService.updateOption(request.params.id, request.params.optionId, {
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.labelDefault !== undefined ? { labelDefault: body.labelDefault } : {}),
          ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        });
        return { data: { id: opt.id, value: opt.value } };
      } catch (err) {
        toHttp(err);
      }
    },
  );

  app.delete<{ Params: { id: string; optionId: string } }>(
    '/api/v1/admin/custom-fields/definitions/:id/options/:optionId',
    { preHandler: requireAdmin('custom_fields:write') },
    async (request, reply) => {
      await assertDefinitionNotHostManaged(request.params.id);
      try {
        await definitionService.deleteOption(request.params.id, request.params.optionId);
        reply.status(204);
        return null;
      } catch (err) {
        toHttp(err);
      }
    },
  );
}
