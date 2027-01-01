import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CreateCustomFieldDefinitionRequest,
  CustomFieldDefinitionRecord,
  CustomFieldOptionDto,
  CustomFieldOptionRecord,
  SupportedEntityType,
  UpdateCustomFieldDefinitionRequest,
} from '@endora-commerce/contracts';
import { ENTITY_EXTENSIONS_INPUT_KEY } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { CustomFieldDefinition } from '../entities/custom-field-definition.entity.js';
import { CustomFieldOption } from '../entities/custom-field-option.entity.js';
import { isEntityTypeServed, isSupportedEntityType } from './custom-field-registry.js';
import type {
  CustomFieldDefinitionsCache,
  CachedDefinition,
} from './custom-field-definitions-cache.js';
import {
  createDefinitionCommand,
  createOptionCommand,
  deleteDefinitionCommand,
  deleteOptionCommand,
  updateDefinitionCommand,
  updateOptionCommand,
} from '../commands/definition-commands.js';
import {
  applyCreateDefinition,
  applyCreateOption,
  applyDeleteDefinition,
  applyDeleteOption,
  applyRenameDefinitionKey,
  applyUpdateDefinition,
  applyUpdateOption,
  assertCustomerInputAndAdminAccess,
  assertListFilterSupported,
  assertWebAddressAllowed,
  assertOptionsRule,
  assertValueTypeOffered,
  CustomFieldDefinitionError,
  normaliseCustomerInput,
} from './custom-field-definition-apply.js';
import {
  toCustomFieldDefinitionRecord,
  toCustomFieldOptionRecord,
} from './custom-field-read-port.js';
import type { CustomFieldValueService } from './custom-field-value.service.js';
import type { DefinitionSource } from './custom-field-value.service.js';
// Feature 080, T053(b) — the apply seam's declaration lives in this module's
// `ports/` directory: a file that compiles to `export {};` and therefore
// carries no runtime binding, which is the property D-171 makes its boundary
// decision on and which this file — exporting the service class and an error
// class beside it — cannot have. Imported here so `implements` still proves the
// class satisfies what the one host module names.
import type {
  CustomFieldDefinitionApplyApi,
  CustomFieldDefinitionApplyCreateInput,
} from '../../ports/index.js';
import { isUuidShape } from '@endora-commerce/contracts';

// Feature 061 — the error class moved next to the shared apply functions;
// re-exported here so existing imports keep working.
export { CustomFieldDefinitionError };

const SELECT_TYPES = new Set(['select', 'multiselect']);

/**
 * A patch's `carryTo` with the stored targets it could not see merged back
 * (feature 162, research R-12): a carry to a type whose owner module is off is
 * not served, so a save made meanwhile must not read as turning it off.
 */
function retainHiddenCarryTargets(
  patch: UpdateCustomFieldDefinitionRequest,
  current: CustomFieldDefinition,
): UpdateCustomFieldDefinitionRequest {
  if (patch.carryTo === undefined) return patch;
  const hidden = current.carryTo.filter(
    (target) => !isEntityTypeServed(target) && !patch.carryTo!.includes(target),
  );
  return hidden.length === 0 ? patch : { ...patch, carryTo: [...patch.carryTo, ...hidden] };
}

/**
 * The definition key a flat custom-field body reserves for a declared form's
 * slot values (`specs/193-admin-form-extensions/` D-300.56, research R-29.4).
 */
export const RESERVED_DEFINITION_KEY = ENTITY_EXTENSIONS_INPUT_KEY;

/**
 * The entities on which a **new** definition may not take
 * {@link RESERVED_DEFINITION_KEY}: the two that take a flat custom-field body.
 * `customer` because its page sends its declared form's slot values under the
 * key beside that body (D-300.56); `order` ahead of the declared form orders
 * will adopt, so no order field takes the key meanwhile (T137 (a), issue
 * #2201). The admin form's pre-send check holds the same set.
 */
export const RESERVED_KEY_ENTITY_TYPES: ReadonlySet<string> = new Set<SupportedEntityType>(['customer', 'order']);

/**
 * Refuse a **new** definition keyed {@link RESERVED_DEFINITION_KEY} on an
 * entity of {@link RESERVED_KEY_ENTITY_TYPES}.
 *
 * The create path's alone: organizations nest their custom fields under
 * `customFieldValues`, so no other entity takes a flat body. The shared key
 * grammar, the `apply*` seam and the connector rename are left alone, and a
 * stored definition keyed `extensions` keeps working — the route reads the key
 * as that field.
 */
export function assertDefinitionKeyNotReserved(entityType: string, key: string): void {
  if (RESERVED_KEY_ENTITY_TYPES.has(entityType) && key === RESERVED_DEFINITION_KEY) {
    throw new CustomFieldDefinitionError(
      'key_reserved',
      `"${key}" is reserved on customer and order fields: their custom-field requests keep it for the fields modules add.`,
      { key, entityType },
    );
  }
}

/**
 * CustomFieldDefinitionService (feature 055) — CRUD over definitions and options.
 *
 * All mutations run through the Command Bus (Principle XIII); the bus writes the
 * audit entry, so this service never calls the audit writer by hand. Reads are
 * served from the per-`entityType` cache and every committed mutation publishes a
 * cross-process invalidation. Implements {@link DefinitionSource} so the value
 * service can validate host writes against the live definitions, and
 * {@link CustomFieldDefinitionApplyApi} so host modules can mutate definitions
 * co-transactionally with their own data (feature 061).
 */
export class CustomFieldDefinitionService implements DefinitionSource, CustomFieldDefinitionApplyApi {
  /** Set post-construction to break the definition⇄value service cycle (used by change guards). */
  private valueService?: CustomFieldValueService;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly cache: CustomFieldDefinitionsCache,
    private readonly commandBus: CommandBus,
    /**
     * Feature 175 — told the entity type of every committed definition or
     * option change, after the cache fan-out: the storefront's cached copy of
     * an input surface's open fields is dropped from here (research R-7).
     */
    private readonly onDefinitionsChanged?: (entityType: SupportedEntityType) => void,
  ) {}

  setValueService(v: CustomFieldValueService): void {
    this.valueService = v;
  }

  // ---- Reads --------------------------------------------------------------

  /** Live definitions (with options) for one entity type, cached per type. */
  async listForEntity(entityType: SupportedEntityType): Promise<CachedDefinition[]> {
    if (!isSupportedEntityType(entityType)) return [];
    return this.cache.getForEntity(entityType, () => this.loadForEntity(entityType));
  }

  /**
   * The same list, past the cache, and every other process's cache with it
   * (D-97.1).
   *
   * A consumer that composes its own rows against these definitions is the only
   * party that can *detect* a stale entry — it knows what its rows say — and
   * this module is the only one that may *resolve* it, because the cache is its
   * own. The invalidation is the same fan-out a committed definition Command
   * publishes, so the reload converges every process rather than only this one.
   *
   * This is what `catalog` used to do by calling `publishInvalidate` through an
   * optional widening of the read port, which the `lazyPort` proxy made
   * always-truthy and therefore always wrong when the real provider lacked it.
   */
  async listForEntityFresh(entityType: SupportedEntityType): Promise<CachedDefinition[]> {
    if (!isSupportedEntityType(entityType)) return [];
    await this.cache.publishInvalidate(entityType);
    return this.listForEntity(entityType);
  }

  private async loadForEntity(entityType: SupportedEntityType): Promise<CachedDefinition[]> {
    const em = this.emFactory();
    const definitions = await em.find(
      CustomFieldDefinition,
      { entityType },
      { orderBy: { sortOrder: 'asc', key: 'asc' } },
    );
    if (definitions.length === 0) return [];
    const options = await em.find(
      CustomFieldOption,
      { definitionId: { $in: definitions.map((d) => d.id) } },
      { orderBy: { sortOrder: 'asc' } },
    );
    const byDef = new Map<string, CustomFieldOption[]>();
    for (const o of options) {
      const list = byDef.get(o.definitionId) ?? [];
      list.push(o);
      byDef.set(o.definitionId, list);
    }
    return definitions.map((definition) => ({
      definition,
      options: byDef.get(definition.id) ?? [],
    }));
  }

  /** All definitions across every (or one) entity type, options embedded. */
  async listAll(entityType?: SupportedEntityType): Promise<CachedDefinition[]> {
    if (entityType) return this.listForEntity(entityType);
    const em = this.emFactory();
    const definitions = await em.find(
      CustomFieldDefinition,
      {},
      { orderBy: { entityType: 'asc', sortOrder: 'asc', key: 'asc' } },
    );
    const options = await em.find(CustomFieldOption, {}, { orderBy: { sortOrder: 'asc' } });
    const byDef = new Map<string, CustomFieldOption[]>();
    for (const o of options) {
      const list = byDef.get(o.definitionId) ?? [];
      list.push(o);
      byDef.set(o.definitionId, list);
    }
    return definitions.map((definition) => ({ definition, options: byDef.get(definition.id) ?? [] }));
  }

  async getById(id: string): Promise<CachedDefinition | null> {
    const em = this.emFactory();
    if (!isUuidShape(id)) return null;
    const definition = await em.findOne(CustomFieldDefinition, { id });
    if (!definition) return null;
    const options = await em.find(
      CustomFieldOption,
      { definitionId: id },
      { orderBy: { sortOrder: 'asc' } },
    );
    return { definition, options };
  }

  // ---- Mutations (via Command Bus) ----------------------------------------

  async create(input: CreateCustomFieldDefinitionRequest): Promise<CustomFieldDefinition> {
    // `specs/193-admin-form-extensions/` D-300.56 — before anything else is read.
    assertDefinitionKeyNotReserved(input.entityType, input.key);
    if (!isSupportedEntityType(input.entityType)) {
      throw new CustomFieldDefinitionError('entity_type_unknown', `Unknown entity type "${input.entityType}".`);
    }
    // Feature 175 — refused before anything is read or written; the create
    // Command judges the same predicate again on its own transaction.
    assertCustomerInputAndAdminAccess({
      ...input,
      customerInput: normaliseCustomerInput(input.customerInput),
      adminAccess: input.adminAccess ?? 'edit',
    });
    assertValueTypeOffered(input.entityType, input.valueType);
    assertOptionsRule(input.valueType, input.options);
    assertListFilterSupported(input.entityType, input.listFilter);
    assertWebAddressAllowed(input.key, input.valueType, input.webAddress);
    const existing = await this.emFactory().findOne(CustomFieldDefinition, {
      entityType: input.entityType,
      key: input.key,
    });
    if (existing) {
      throw new CustomFieldDefinitionError('duplicate_key', `A field "${input.key}" already exists on ${input.entityType}.`);
    }
    const def = await this.commandBus.run(createDefinitionCommand(input, this.valueService));
    await this.definitionsChanged(input.entityType);
    return def;
  }

  async update(id: string, patch: UpdateCustomFieldDefinitionRequest): Promise<CustomFieldDefinition> {
    if (!isUuidShape(id)) throw new CustomFieldDefinitionError('not_found', `Custom field ${id} not found.`);
    const current = await this.emFactory().findOne(CustomFieldDefinition, { id });
    if (!current) throw new CustomFieldDefinitionError('not_found', `Custom field ${id} not found.`);
    assertListFilterSupported(current.entityType, patch.listFilter);
    assertWebAddressAllowed(current.key, patch.valueType ?? current.valueType, patch.webAddress);

    // FR-010: changing valueType while values exist is rejected.
    if (patch.valueType !== undefined && patch.valueType !== current.valueType && this.valueService) {
      const inUse = await this.valueService.hasStoredValues(this.emFactory(), current.entityType, current.key);
      if (inUse) {
        throw new CustomFieldDefinitionError(
          'value_type_locked',
          `Cannot change the value type of "${current.key}" while records hold values. Clear them first.`,
          { key: current.key },
        );
      }
    }
    const def = await this.commandBus.run(
      updateDefinitionCommand(id, retainHiddenCarryTargets(patch, current), this.valueService),
    );
    await this.definitionsChanged(current.entityType);
    return def;
  }

  async delete(id: string): Promise<void> {
    if (!isUuidShape(id)) throw new CustomFieldDefinitionError('not_found', `Custom field ${id} not found.`);
    const current = await this.emFactory().findOne(CustomFieldDefinition, { id });
    if (!current) throw new CustomFieldDefinitionError('not_found', `Custom field ${id} not found.`);
    await this.commandBus.run(deleteDefinitionCommand(id));
    await this.definitionsChanged(current.entityType);
  }

  async createOption(definitionId: string, input: CustomFieldOptionDto): Promise<CustomFieldOption> {
    if (!isUuidShape(definitionId)) throw new CustomFieldDefinitionError('not_found', `Custom field ${definitionId} not found.`);
    const def = await this.emFactory().findOne(CustomFieldDefinition, { id: definitionId });
    if (!def) throw new CustomFieldDefinitionError('not_found', `Custom field ${definitionId} not found.`);
    if (!SELECT_TYPES.has(def.valueType)) {
      throw new CustomFieldDefinitionError('options_forbidden', `Field "${def.key}" does not take options.`);
    }
    const opt = await this.commandBus.run(createOptionCommand(definitionId, input));
    await this.definitionsChanged(def.entityType);
    return opt;
  }

  async updateOption(
    definitionId: string,
    optionId: string,
    patch: Partial<Pick<CustomFieldOptionDto, 'label' | 'labelDefault' | 'isDefault' | 'sortOrder'>>,
  ): Promise<CustomFieldOption> {
    if (!isUuidShape(definitionId)) throw new CustomFieldDefinitionError('not_found', `Custom field ${definitionId} not found.`);
    const def = await this.emFactory().findOne(CustomFieldDefinition, { id: definitionId });
    if (!def) throw new CustomFieldDefinitionError('not_found', `Custom field ${definitionId} not found.`);
    const opt = await this.commandBus.run(updateOptionCommand(definitionId, optionId, patch));
    await this.definitionsChanged(def.entityType);
    return opt;
  }

  async deleteOption(definitionId: string, optionId: string): Promise<void> {
    if (!isUuidShape(definitionId)) throw new CustomFieldDefinitionError('not_found', `Custom field ${definitionId} not found.`);
    const def = await this.emFactory().findOne(CustomFieldDefinition, { id: definitionId });
    if (!def) throw new CustomFieldDefinitionError('not_found', `Custom field ${definitionId} not found.`);
    if (!isUuidShape(optionId)) throw new CustomFieldDefinitionError('not_found', `Option ${optionId} not found.`);
    const option = await this.emFactory().findOne(CustomFieldOption, { id: optionId });
    if (!option) throw new CustomFieldDefinitionError('not_found', `Option ${optionId} not found.`);
    // FR-010: an in-use option cannot be removed while records reference it.
    if (this.valueService) {
      const inUse = await this.valueService.isOptionInUse(
        this.emFactory(),
        def.entityType,
        def.key,
        option.value,
      );
      if (inUse) {
        throw new CustomFieldDefinitionError(
          'option_in_use',
          `Option "${option.value}" is in use and cannot be removed.`,
          { value: option.value, label: option.labelDefault },
        );
      }
    }
    await this.commandBus.run(deleteOptionCommand(definitionId, optionId, this.valueService));
    await this.definitionsChanged(def.entityType);
  }

  // ---- Transactional apply seam (feature 061, CustomFieldDefinitionApplyApi)

  async applyCreate(
    em: EntityManager,
    input: CustomFieldDefinitionApplyCreateInput,
  ): Promise<CustomFieldDefinitionRecord> {
    return toCustomFieldDefinitionRecord(await applyCreateDefinition(em, input));
  }

  async applyUpdate(
    em: EntityManager,
    id: string,
    patch: UpdateCustomFieldDefinitionRequest,
  ): Promise<CustomFieldDefinitionRecord> {
    return toCustomFieldDefinitionRecord(
      await applyUpdateDefinition(em, id, patch, this.valueService),
    );
  }

  async applyRenameKey(
    em: EntityManager,
    id: string,
    expectedKey: string,
    newKey: string,
  ): Promise<CustomFieldDefinitionRecord> {
    return toCustomFieldDefinitionRecord(
      await applyRenameDefinitionKey(em, id, expectedKey, newKey),
    );
  }

  async applyDelete(em: EntityManager, id: string): Promise<void> {
    await applyDeleteDefinition(em, id);
  }

  async applyCreateOption(
    em: EntityManager,
    definitionId: string,
    input: CustomFieldOptionDto,
  ): Promise<CustomFieldOptionRecord> {
    return toCustomFieldOptionRecord(await applyCreateOption(em, definitionId, input));
  }

  async applyUpdateOption(
    em: EntityManager,
    definitionId: string,
    optionId: string,
    patch: Partial<Pick<CustomFieldOptionDto, 'label' | 'labelDefault' | 'isDefault' | 'sortOrder'>>,
  ): Promise<CustomFieldOptionRecord> {
    return toCustomFieldOptionRecord(await applyUpdateOption(em, definitionId, optionId, patch));
  }

  async applyDeleteOption(em: EntityManager, definitionId: string, optionId: string): Promise<void> {
    await applyDeleteOption(em, definitionId, optionId, this.valueService);
  }

  /** Post-commit cache fan-out for apply-seam callers (also used internally after every command). */
  async publishInvalidate(entityType: SupportedEntityType): Promise<void> {
    await this.definitionsChanged(entityType);
  }

  /** Every committed definition or option change: the cache fan-out, then the change hook (feature 175). */
  private async definitionsChanged(entityType: SupportedEntityType): Promise<void> {
    await this.cache.publishInvalidate(entityType);
    this.onDefinitionsChanged?.(entityType);
  }
}
