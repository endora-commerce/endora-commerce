import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  isCustomFieldDefinitionFailure,
  type CreateAttributeRequest,
  type CustomFieldDefinitionWithOptions,
  type CustomFieldOptionDto,
  type UpdateAttributeRequest,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { CustomFieldDefinitionApplyApi } from '@endora-commerce/mod-custom-fields/ports';

import { ProductAttribute } from '../entities/product-attribute.entity.js';
import {
  cfToLegacyValueType,
  legacyToCfType,
  resolveAttributeApiType,
} from '../services/attribute-type-mapping.js';
import {
  isValidOptionValue,
  validateOptionList,
  type ValidationError as OptionListError,
} from '../services/attribute-option-validator.js';
import type { CatalogAttributeOptionView } from '../services/catalog-attribute-read.service.js';
import {
  assertContentAttributeShape,
  assertTypeChangeAllowed,
} from '../services/content-attribute-rules.js';
import { readAttributeUsage } from '../services/attribute-usage.js';

/**
 * Catalog attribute + option Commands (feature 061, Principle XIII).
 *
 * Each factory returns a {@link Command} the CommandBus runs co-transactionally:
 * the definition write goes through the custom_fields transactional apply seam
 * (`CustomFieldDefinitionApplyApi`, contracts/custom-fields-product-host.md §3)
 * on the SAME EntityManager as the catalog extension write, so the total-1:1
 * definition⇄extension invariant holds atomically (research §R4). The bus
 * writes exactly one audit row per operator action; the caller
 * (CatalogAdminService) publishes the CF cache invalidation post-commit.
 *
 * `attribute.updated.v1` is emitted on attribute create, every attribute
 * update and — since feature 172 (research R-21) — attribute delete, with both
 * flags `false` there, so `search` and `price_lists` drop the key from what they
 * compute. Never on option CRUD (reindex trigger contract, research §R10).
 */

/**
 * The apply seam's type, named **once** in this module (D-77).
 *
 * `catalog` reached `custom_fields` from two files; the second is
 * `catalog-admin.service.ts`, which names this re-export, so the residue the
 * boundary ledger carries is one type in one file rather than one type in two
 * — and it is the entry the foreign key actually entails.
 *
 * It is a re-export rather than a local declaration on purpose. `lazyPort<T>`
 * is an unchecked cast: with the type declared on the consumer's side nothing
 * would verify that `custom_fields` still satisfies it, and today's
 * compile-time proof — the provider's class implements the interface the
 * consumer imports — is what stands between an FK-backed invariant and a
 * runtime surprise.
 *
 * **The specifier is the owner's `ports/` directory since T053(b)**, not its
 * definition service. That file compiles to `export {};` — no runtime binding
 * — which is the property D-171 makes its boundary decision on, and it is the
 * directory that becomes the package's `./ports` when `custom_fields` moves,
 * at which point this line is the whole of the consumer-side edit. Until then
 * it is still a relative specifier and `check:module-boundary` still counts it:
 * `resolveModulePackage` returns `null` for anything starting with `.`, so
 * there is no subpath for the exemption to apply to.
 */
export type { CustomFieldDefinitionApplyApi };

export interface AttributeCommandDeps {
  /** The custom_fields transactional apply seam (definition/option writes). */
  apply: CustomFieldDefinitionApplyApi;
  /**
   * Committed-state definition read (capture snapshots + guard inputs).
   *
   * Served by `CustomFieldDefinitionReadPort.getById` since T053(b) — a read,
   * so it takes no `EntityManager` and does not belong on the apply seam that
   * used to answer it (D-169).
   */
  readDefinition: (id: string) => Promise<CustomFieldDefinitionWithOptions | null>;
}

export interface AttributeMutationResult {
  extensionId: string;
  definitionId: string;
  key: string;
  isSearchable: boolean;
  isFilterable: boolean;
}

/**
 * Map an apply-seam failure onto the catalog admin API's legacy HTTP surface.
 *
 * D-77's second narrowing: this used to be `err instanceof
 * CustomFieldDefinitionError`, which imported a constructor out of another
 * module to read a string field off it. `isCustomFieldDefinitionFailure` is the
 * published guard over the published code union, so the narrowing is structural
 * and the class stops crossing the boundary.
 */
function toCatalogHttpError(err: unknown, attributeKey: string, option?: { value: string }): never {
  if (isCustomFieldDefinitionFailure(err)) {
    switch (err.code) {
      // Issue #624 (#86) — the three refusals the stored state makes have codes
      // of their own; the published failure carries no values, so the attribute
      // (and the option) the Command already holds fill `details`.
      case 'duplicate_key':
        throw new HttpError(409, ERROR_CODES.ATTRIBUTE_KEY_TAKEN, `Attribute key "${attributeKey}" already exists.`, {
          attributeKey,
        });
      case 'not_found':
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, err.message);
      case 'value_type_locked':
        throw new HttpError(409, ERROR_CODES.ATTRIBUTE_VALUE_TYPE_LOCKED, err.message, { attributeKey });
      case 'option_in_use':
        // The custom-fields probe, behind catalog's own count: no count to name.
        throw new HttpError(409, ERROR_CODES.ATTRIBUTE_OPTION_IN_USE, err.message, {
          attributeKey,
          ...(option ? { value: option.value } : {}),
        });
      // Feature 172 — a value type the host does not offer: a malformed request.
      case 'value_type_unsupported':
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, err.message);
      default:
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, err.message);
    }
  }
  throw err;
}

function attributeEvent(result: AttributeMutationResult): {
  eventName: 'attribute.updated.v1';
  payload: {
    eventId: string;
    occurredAt: string;
    attributeKey: string;
    isSearchable: boolean;
    isFilterable: boolean;
  };
} {
  return {
    eventName: 'attribute.updated.v1',
    payload: {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      attributeKey: result.key,
      isSearchable: result.isSearchable,
      isFilterable: result.isFilterable,
    },
  };
}

/** Normalize the create request's option forms (rich `options` wins over legacy `enumValues`). */
function normalizeCreateOptions(req: CreateAttributeRequest): CustomFieldOptionDto[] {
  if (req.options && req.options.length > 0) {
    return req.options.map((o, i) => ({
      value: o.value,
      label: o.label ?? {},
      labelDefault: o.labelDefault,
      isDefault: o.isDefault ?? false,
      sortOrder: o.sortOrder ?? i,
    }));
  }
  if (req.enumValues && req.enumValues.length > 0) {
    return req.enumValues.map((v, i) => ({
      value: v,
      label: {},
      labelDefault: v,
      isDefault: false,
      sortOrder: i,
    }));
  }
  return [];
}

// ---------------------------------------------------------------------------
// Attribute commands
// ---------------------------------------------------------------------------

export function createAttributeCommand(
  deps: AttributeCommandDeps,
  req: CreateAttributeRequest,
  input: { extensionId: string; sortOrder: number },
): Command<AttributeMutationResult> {
  return {
    action: 'catalog.attribute.create',
    objectType: 'product_attribute',
    objectId: input.extensionId,
    run: async ({ em }) => {
      const resolved = resolveAttributeApiType(req);
      if (
        resolved.displayAsSlider &&
        resolved.valueType !== 'number' &&
        resolved.valueType !== 'price'
      ) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          `displayAsSlider is only valid for valueType="number" or "price"; got "${resolved.valueType}".`,
        );
      }
      // Feature 172 (research R-6) — a Page Builder content attribute holds
      // every capability off (FR-003); feature 174 — `scopable` among them,
      // its languages being the content envelope's (FR-004, FR-040).
      if (resolved.valueType === 'page_builder') {
        assertContentAttributeShape({
          isSearchable: req.isSearchable,
          isFilterable: req.isFilterable,
          isVariantAxis: req.isVariantAxis,
          // The type resolver drops the flag for a non-numeric type; the
          // request is judged on what it asked for.
          displayAsSlider: req.displayAsSlider ?? resolved.displayAsSlider,
          isComparable: req.isComparable,
          quickSearchable: req.quickSearchable,
          isPromoRule: req.isPromoRule,
          isPriceRule: req.isPriceRule,
          massEditable: req.massEditable,
          isRequired: req.isRequired,
          isVisibleOnProductPage: req.isVisibleOnProductPage,
          scopable: req.scopable,
        });
      }
      const labelDefault =
        req.labelDefault ??
        req.label['en-US'] ??
        Object.values(req.label)[0] ??
        req.key;
      const triple = legacyToCfType(resolved.valueType);
      const options = normalizeCreateOptions(req);
      // Catalog option guards (at-most-one default for single-select styles).
      if (options.length > 0 && triple.cfValueType !== 'multiselect') {
        const check = validateOptionList(options, resolved.valueType);
        if (!check.ok) {
          const first = check.errors[0]!;
          throw new HttpError(
            first.code === 'attribute_type_unsupported' || first.code === 'invalid_option_value'
              ? 400
              : 409,
            ERROR_CODES.VALIDATION_FAILED,
            first.message,
          );
        }
      }

      let definitionId: string;
      try {
        const def = await deps.apply.applyCreate(em, {
          entityType: 'product',
          key: req.key,
          label: req.label,
          labelDefault,
          valueType: triple.cfValueType,
          required: req.isRequired ?? false,
          // A product attribute is catalogue data: whether a shopper sees it is
          // decided by this module's own attribute flags, and `custom_fields`
          // does not consult the audience for a host-managed type. `customer`
          // states what is true of it rather than leaving it to read as hidden.
          audience: 'customer',
          sortOrder: input.sortOrder,
          config: {},
          options,
          // Feature 175 (FR-036) — the admin panel's affordance; the apply
          // seam refuses a required attribute that is not `edit` (SD-2).
          ...(req.adminAccess !== undefined ? { adminAccess: req.adminAccess } : {}),
        });
        definitionId = def.id;
        // The extension references the definition by plain uuid (no ORM
        // relation), so the definition row MUST hit the DB before the
        // extension insert — MikroORM cannot infer the ordering itself.
        await em.flush();
      } catch (err) {
        toCatalogHttpError(err, req.key);
      }

      em.create(ProductAttribute, {
        id: input.extensionId,
        customFieldDefinitionId: definitionId,
        selectDisplay: triple.selectDisplay,
        numericKind: triple.numericKind,
        isSearchable: req.isSearchable,
        isFilterable: req.isFilterable,
        isVariantAxis: req.isVariantAxis,
        displayAsSlider: resolved.displayAsSlider,
        isComparable: req.isComparable ?? false,
        isPromoRule: req.isPromoRule ?? false,
        isPriceRule: req.isPriceRule ?? false,
        filterPosition: req.filterPosition ?? 0,
        isVisibleOnProductPage: req.isVisibleOnProductPage ?? false,
        scopable: req.scopable ?? false,
        massEditable: req.massEditable ?? false,
        quickSearchable: req.quickSearchable ?? false,
      });
      await em.flush();

      return {
        result: {
          extensionId: input.extensionId,
          definitionId,
          key: req.key,
          isSearchable: req.isSearchable,
          isFilterable: req.isFilterable,
        },
        before: null,
        after: { key: req.key, valueType: resolved.valueType },
      };
    },
    event: attributeEvent,
  };
}

export function updateAttributeCommand(
  deps: AttributeCommandDeps,
  extensionId: string,
  req: UpdateAttributeRequest,
): Command<AttributeMutationResult> {
  return {
    action: 'catalog.attribute.update',
    objectType: 'product_attribute',
    objectId: extensionId,
    run: async ({ em }) => {
      const ext = await em.findOne(ProductAttribute, { id: extensionId });
      if (!ext) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute "${extensionId}" not found.`);
      }
      const cached = await deps.readDefinition(ext.customFieldDefinitionId);
      if (!cached) {
        throw new HttpError(
          404,
          ERROR_CODES.NOT_FOUND,
          `Attribute "${extensionId}" has no backing definition.`,
        );
      }
      const def = cached.definition;
      const currentLegacyType = cfToLegacyValueType(
        def.valueType,
        ext.selectDisplay,
        ext.numericKind,
      );
      const before = {
        label: def.label,
        labelDefault: def.labelDefault,
        isSearchable: ext.isSearchable,
        isFilterable: ext.isFilterable,
        valueType: currentLegacyType,
      };

      // -- Extension flags -------------------------------------------------
      if (req.isSearchable !== undefined) ext.isSearchable = req.isSearchable;
      if (req.isFilterable !== undefined) ext.isFilterable = req.isFilterable;
      if (req.isVariantAxis !== undefined) ext.isVariantAxis = req.isVariantAxis;
      if (req.isComparable !== undefined) ext.isComparable = req.isComparable;
      if (req.isPromoRule !== undefined) ext.isPromoRule = req.isPromoRule;
      if (req.isPriceRule !== undefined) ext.isPriceRule = req.isPriceRule;
      if (req.filterPosition !== undefined) ext.filterPosition = req.filterPosition;
      if (req.isVisibleOnProductPage !== undefined) {
        ext.isVisibleOnProductPage = req.isVisibleOnProductPage;
      }
      if (req.scopable !== undefined) ext.scopable = req.scopable;
      if (req.massEditable !== undefined) ext.massEditable = req.massEditable;
      if (req.quickSearchable !== undefined) ext.quickSearchable = req.quickSearchable;

      // -- Type change (API form) — re-derives valueType + displayAsSlider ---
      let newLegacyType = currentLegacyType;
      if (req.type !== undefined) {
        const resolved = resolveAttributeApiType({
          type: req.type,
          ...(req.numericKind !== undefined ? { numericKind: req.numericKind } : {}),
          ...(req.displayAsSlider !== undefined
            ? { displayAsSlider: req.displayAsSlider }
            : {}),
        });
        newLegacyType = resolved.valueType;
        ext.displayAsSlider = resolved.displayAsSlider;
      } else if (req.displayAsSlider !== undefined) {
        // Same valueType-vs-displayAsSlider rule as create.
        // A content attribute's refusal names the flag (feature 172, below).
        if (
          req.displayAsSlider &&
          currentLegacyType !== 'number' &&
          currentLegacyType !== 'price' &&
          currentLegacyType !== 'page_builder'
        ) {
          // Issue #624 (#86) — the stored type refuses it, so a code of its own;
          // on create the same rule judges the request alone and stays
          // `VALIDATION_FAILED`.
          throw new HttpError(
            400,
            ERROR_CODES.ATTRIBUTE_SLIDER_NOT_SUPPORTED,
            `displayAsSlider is only valid for valueType="number" or "price"; got "${currentLegacyType}".`,
            { attributeKey: def.key, valueType: currentLegacyType },
          );
        }
        ext.displayAsSlider = req.displayAsSlider;
      }
      // Feature 172 (research R-6) — the type never moves to or from
      // `page_builder` (FR-005), and a content attribute is judged on its
      // **effective** flags: the stored ones with this patch applied.
      assertTypeChangeAllowed(currentLegacyType, newLegacyType, def.key);
      if (newLegacyType === 'page_builder') {
        assertContentAttributeShape(
          {
            isSearchable: ext.isSearchable,
            isFilterable: ext.isFilterable,
            isVariantAxis: ext.isVariantAxis,
            displayAsSlider: req.displayAsSlider ?? ext.displayAsSlider,
            isComparable: ext.isComparable,
            quickSearchable: ext.quickSearchable,
            isPromoRule: ext.isPromoRule,
            isPriceRule: ext.isPriceRule,
            massEditable: ext.massEditable,
            isRequired: req.isRequired ?? def.required,
            isVisibleOnProductPage: ext.isVisibleOnProductPage,
            scopable: ext.scopable,
          },
          // Issue #1218 (#86) — the stored type refuses the flag: a code of its own.
          { attributeKey: def.key },
        );
      }
      const triple = legacyToCfType(newLegacyType);
      ext.selectDisplay = triple.selectDisplay;
      ext.numericKind = triple.numericKind;

      // -- Generic-part patch through the apply seam -------------------------
      const patch: Record<string, unknown> = {};
      if (req.label !== undefined) patch['label'] = req.label;
      if (req.labelDefault !== undefined) patch['labelDefault'] = req.labelDefault;
      if (req.isRequired !== undefined) patch['required'] = req.isRequired;
      if (req.adminAccess !== undefined) patch['adminAccess'] = req.adminAccess;
      if (triple.cfValueType !== def.valueType) patch['valueType'] = triple.cfValueType;
      if (Object.keys(patch).length > 0) {
        try {
          await deps.apply.applyUpdate(em, def.id, patch);
        } catch (err) {
          toCatalogHttpError(err, def.key);
        }
      }
      await em.flush();

      return {
        result: {
          extensionId,
          definitionId: def.id,
          key: def.key,
          isSearchable: ext.isSearchable,
          isFilterable: ext.isFilterable,
        },
        before,
        after: {
          isSearchable: ext.isSearchable,
          isFilterable: ext.isFilterable,
          valueType: newLegacyType,
        },
      };
    },
    event: attributeEvent,
  };
}

export function deleteAttributeCommand(
  deps: AttributeCommandDeps,
  target: {
    /** The route affordance the operator used — kept as the audit objectId (legacy parity). */
    idOrKey: string;
    extensionId: string;
    definitionId: string;
    key: string;
    legacyValueType: string;
    /**
     * Spec 202 (FR-031) — whether the "products still use it" refusal may say how many. `false` for
     * a caller whose product scope is narrowed: the guard counts every product, hidden ones
     * included, so the number would disclose them; the refusal is then given without it.
     */
    discloseProductCount: boolean;
  },
): Command<void> {
  return {
    action: 'catalog.attribute.delete',
    objectType: 'product_attribute',
    objectId: target.idOrKey,
    run: async ({ em }) => {
      const ext = await em.findOne(ProductAttribute, { id: target.extensionId });
      if (!ext) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute "${target.idOrKey}" not found.`);
      }
      // Feature 172 (research R-21) — the guard reads the same usage the admin
      // dialog shows (`GET …/attributes/:idOrKey/usage`), on this Command's
      // EntityManager so it sees the state of the transaction it guards
      // (issue #200).
      // The guard counts every product: a delete is refused while any product uses the attribute.
      const usage = await readAttributeUsage(em, target, null);
      if (usage.attributeSetCount > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.ATTRIBUTE_IN_USE,
          `Attribute is still referenced by ${usage.attributeSetCount} attribute set(s); remove from sets first.`,
          { code: 'attribute_sets', attributeKey: target.key, attributeSetCount: usage.attributeSetCount },
        );
      }
      // A baseline value, a per-channel override or a variant value on a
      // product that is not soft-deleted. Operator data is never erased by side
      // effect (feature 012 FR-006); a soft-deleted product no longer blocks.
      if (usage.productValueCount > 0 && !target.discloseProductCount) {
        throw new HttpError(
          409,
          ERROR_CODES.ATTRIBUTE_IN_USE,
          'Attribute is still referenced by products; clear values first.',
          { code: 'products_uncounted', attributeKey: target.key },
        );
      }
      if (usage.productValueCount > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.ATTRIBUTE_IN_USE,
          `Attribute is still referenced by ${usage.productValueCount} product(s); clear values first.`,
          { code: 'products', attributeKey: target.key, productCount: usage.productValueCount },
        );
      }
      // Page Builder content goes with its attribute (FR-007) — every row,
      // a soft-deleted product's too; the FK cascade is the backstop. The audit
      // row records how many, never a document.
      const removedContent = (await em.execute(
        `delete from product_content_values where product_attribute_id = ? returning id`,
        [target.extensionId],
      )) as Array<{ id: string }>;
      // Remove the extension FIRST (FK RESTRICT extension → definition), then
      // the definition (+ options) through the apply seam.
      em.remove(ext);
      await em.flush();
      try {
        await deps.apply.applyDelete(em, target.definitionId);
      } catch (err) {
        toCatalogHttpError(err, target.key);
      }
      await em.flush();
      return {
        result: undefined,
        before: {
          key: target.key,
          valueType: target.legacyValueType,
          productContentCount: removedContent.length,
        },
        after: null,
      };
    },
    // Research R-21 — the key is now neither searchable nor filterable: `search`
    // rebuilds its attribute settings and `price_lists` recomputes its surface.
    event: () =>
      attributeEvent({
        extensionId: target.extensionId,
        definitionId: target.definitionId,
        key: target.key,
        isSearchable: false,
        isFilterable: false,
      }),
  };
}

// ---------------------------------------------------------------------------
// Option commands
// ---------------------------------------------------------------------------

/** The slice of the composed view the option commands need. */
export interface AttributeOptionCommandTarget {
  extensionId: string;
  definitionId: string;
  key: string;
  /** Legacy 8-value form (drives the catalog option-list guards). */
  valueType: string;
  options: CatalogAttributeOptionView[];
}

export interface AttributeOptionResult {
  id: string;
  attributeId: string;
  value: string;
  label: Record<string, string>;
  labelDefault: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

function optionResult(
  attr: AttributeOptionCommandTarget,
  option: {
    id: string;
    value: string;
    label: Record<string, string>;
    labelDefault: string;
    isDefault: boolean;
    sortOrder: number;
    createdAt: Date;
    updatedAt: Date;
  },
): AttributeOptionResult {
  return {
    id: option.id,
    attributeId: attr.extensionId,
    value: option.value,
    label: option.label ?? {},
    labelDefault: option.labelDefault,
    isDefault: option.isDefault,
    sortOrder: option.sortOrder,
    createdAt: option.createdAt,
    updatedAt: option.updatedAt,
  };
}

/**
 * An option write the attribute's **stored** options or type refuse (issue
 * #624, #86): a value the attribute already has, a second default where one
 * default is allowed, options on a type that takes none. A malformed value in
 * the request stays `VALIDATION_FAILED`. `value` is the option being written.
 */
function optionListRefusal(
  error: OptionListError,
  attr: AttributeOptionCommandTarget,
  value: string,
): HttpError {
  switch (error.code) {
    case 'duplicate_value':
      return new HttpError(409, ERROR_CODES.ATTRIBUTE_OPTION_VALUE_TAKEN, error.message, {
        attributeKey: attr.key,
        value: error.value ?? value,
      });
    case 'default_option_ambiguous':
      return new HttpError(409, ERROR_CODES.ATTRIBUTE_DEFAULT_OPTION_TAKEN, error.message, {
        attributeKey: attr.key,
        value,
      });
    case 'attribute_type_unsupported':
      return new HttpError(400, ERROR_CODES.ATTRIBUTE_OPTIONS_NOT_SUPPORTED, error.message, {
        attributeKey: attr.key,
        valueType: attr.valueType,
      });
    case 'invalid_option_value':
      return new HttpError(400, ERROR_CODES.VALIDATION_FAILED, error.message);
  }
}

export function createAttributeOptionCommand(
  deps: AttributeCommandDeps,
  attr: AttributeOptionCommandTarget,
  input: {
    value: string;
    label?: Record<string, string> | undefined;
    labelDefault: string;
    isDefault?: boolean | undefined;
    sortOrder?: number | undefined;
  },
): Command<AttributeOptionResult> {
  return {
    action: 'catalog.attribute_option.create',
    objectType: 'attribute_option',
    objectId: 'new',
    run: async ({ em }) => {
      if (!isValidOptionValue(input.value)) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          `invalid_option_value: ${input.value}`,
        );
      }
      const candidate = {
        value: input.value,
        labelDefault: input.labelDefault,
        isDefault: input.isDefault ?? false,
      };
      const result = validateOptionList(
        [
          ...attr.options.map((o) => ({
            value: o.value,
            labelDefault: o.labelDefault,
            isDefault: o.isDefault,
          })),
          candidate,
        ],
        attr.valueType,
      );
      if (!result.ok) {
        throw optionListRefusal(result.errors[0]!, attr, input.value);
      }
      const sortOrder =
        input.sortOrder ??
        (attr.options.length > 0
          ? Math.max(...attr.options.map((o) => o.sortOrder)) + 1
          : 0);
      try {
        const opt = await deps.apply.applyCreateOption(em, attr.definitionId, {
          value: input.value,
          label: input.label ?? {},
          labelDefault: input.labelDefault,
          isDefault: input.isDefault ?? false,
          sortOrder,
        });
        await em.flush();
        return {
          result: optionResult(attr, opt),
          before: null,
          after: { attributeId: attr.extensionId, value: input.value },
        };
      } catch (err) {
        toCatalogHttpError(err, attr.key);
      }
    },
  };
}

export function updateAttributeOptionCommand(
  deps: AttributeCommandDeps,
  attr: AttributeOptionCommandTarget,
  optionId: string,
  input: {
    label?: Record<string, string> | undefined;
    labelDefault?: string | undefined;
    isDefault?: boolean | undefined;
    sortOrder?: number | undefined;
  },
): Command<AttributeOptionResult> {
  return {
    action: 'catalog.attribute_option.update',
    objectType: 'attribute_option',
    objectId: optionId,
    run: async ({ em }) => {
      const existing = attr.options.find((o) => o.id === optionId);
      if (!existing) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute option ${optionId} not found.`);
      }
      const before = {
        label: existing.label,
        labelDefault: existing.labelDefault,
        sortOrder: existing.sortOrder,
        isDefault: existing.isDefault,
      };
      if (input.isDefault === true) {
        const reslist = attr.options.map((o) => ({
          value: o.value,
          labelDefault: o.labelDefault,
          isDefault: o.id === optionId ? true : o.isDefault,
        }));
        const result = validateOptionList(reslist, attr.valueType);
        if (!result.ok) {
          throw optionListRefusal(result.errors[0]!, attr, existing.value);
        }
      }
      try {
        const opt = await deps.apply.applyUpdateOption(em, attr.definitionId, optionId, {
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.labelDefault !== undefined ? { labelDefault: input.labelDefault } : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        });
        await em.flush();
        return {
          result: optionResult(attr, opt),
          before,
          after: {
            labelDefault: opt.labelDefault,
            sortOrder: opt.sortOrder,
            isDefault: opt.isDefault,
          },
        };
      } catch (err) {
        toCatalogHttpError(err, attr.key);
      }
    },
  };
}

export function deleteAttributeOptionCommand(
  deps: AttributeCommandDeps,
  attr: AttributeOptionCommandTarget,
  optionId: string,
  /**
   * Spec 202 (FR-031) — whether the "products still carry it" refusal may say how many. `false` for
   * a caller whose product scope is narrowed: the guard counts every product, hidden ones included,
   * so the number would disclose them; the refusal is then the token-less, count-free one.
   */
  options: { discloseProductCount: boolean },
): Command<void> {
  return {
    action: 'catalog.attribute_option.delete',
    objectType: 'attribute_option',
    objectId: optionId,
    run: async ({ em }) => {
      const existing = attr.options.find((o) => o.id === optionId);
      if (!existing) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute option ${optionId} not found.`);
      }
      // Catalog's authoritative in-use check (the CF probe is defense-in-depth
      // for flat shapes — research §R9). Shape-aware: a language-scoped
      // attribute stores `{ "<key>": { "<lang>": value } }` (value is a scalar
      // for single-select styles or an array for multiselect), which the flat
      // `->>key = value` probe would miss — so every stored shape is checked:
      //   object → any language slot equals the value / contains it in-array;
      //   array  → flat multiselect containment;
      //   else   → flat scalar equality.
      // Inside the Command's transaction — see the note in the delete command.
      const refs = (await em
        .execute<Array<{ count: string }>>(
          `select count(*)::text as count
             from products p
            where case jsonb_typeof(p.attribute_values -> ?)
                    when 'object' then exists (
                      select 1
                        from jsonb_each(p.attribute_values -> ?) kv
                       where (jsonb_typeof(kv.value) = 'array' and kv.value \\? ?)
                          or kv.value #>> '{}' = ?
                    )
                    when 'array' then (p.attribute_values -> ?) \\? ?
                    else p.attribute_values ->> ? = ?
                  end`,
          [
            attr.key,
            attr.key,
            existing.value,
            existing.value,
            attr.key,
            existing.value,
            attr.key,
            existing.value,
          ],
        )) as Array<{ count: string }>;
      const productCount = Number(refs[0]?.count ?? '0');
      if (productCount > 0 && !options.discloseProductCount) {
        throw new HttpError(
          409,
          ERROR_CODES.ATTRIBUTE_OPTION_IN_USE,
          `Products still carry the value '${existing.value}'.`,
          { attributeKey: attr.key, value: existing.value },
        );
      }
      if (productCount > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.ATTRIBUTE_OPTION_IN_USE,
          `${productCount} product(s) still carry the value '${existing.value}'.`,
          { code: 'products', attributeKey: attr.key, value: existing.value, productCount },
        );
      }
      try {
        await deps.apply.applyDeleteOption(em, attr.definitionId, optionId);
        await em.flush();
      } catch (err) {
        toCatalogHttpError(err, attr.key, { value: existing.value });
      }
      return {
        result: undefined,
        before: { attributeId: attr.extensionId, value: existing.value },
        after: null,
      };
    },
  };
}
