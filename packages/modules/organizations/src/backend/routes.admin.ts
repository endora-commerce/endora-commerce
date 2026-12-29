import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { NotFoundError, raw } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type ModerationEvaluationListResponse,
  type OrganizationModerationSummary,
  adminPatchOrganizationRequestSchema,
  adminUpdateAddressRequestSchema,
  createAddressRequestSchema,
  type AdminOrganizationAddress,
  type AddressRecord,
  adminRecoverOrgAccessRequestSchema,
  adminDirectMemberToRoleRequestSchema,
  adminAssignMemberRoleRequestSchema,
  adminPatchMemberProfileRequestSchema,
  adminSetMemberRollupRequestSchema,
  assignOrganizationParentRequestSchema,
  setCreditInheritanceModeRequestSchema,
  inviteMemberToRoleRequestSchema,
  customFieldFilterUnavailable,
  customFieldFiltersQueryParamSchema,
  isCustomFieldFilterUnavailableFailure,
  isCustomFieldValidationFailure,
  type AddressServicePort,
  type CustomFieldFilters,
  type CustomFieldListFilterCondition,
  type CustomFieldListFilterPort,
  type CustomFieldValuePort,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type CustomerEmailVerificationPort,
  type OrganizationRoleReadPort,
  type OrganizationRoleRef,
  type AdminOrganization,
  type AdminOrganizationDetail,
  type AdminOrganizationListResponse,
  adminOrganizationListPageQuerySchema,
  type AdminOrganizationMember,
  AdminOrganizationCreateBodySchema,
  adminTaxIdScopeSetBodySchema,
  adminOrganizationConvertToCompanyBodySchema,
  adminOrganizationChangeTaxIdBodySchema,
  normalizeTaxId,
  type AdminTaxIdScopeResponse,
  OrganizationSalesChannelsUpdateBodySchema,
  type DictionaryValidator,
  type OrganizationSalesChannelsResponse,
  type SalesRepAssignmentPort,
  isUuidShape,
  ExtensionsQuerySchema,
} from '@endora-commerce/contracts';
import { escapeLikePattern } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { getTenantContext, orgScopeTest, orgScopeWhere } from '@endora-commerce/platform/tenancy';
import type { OrganizationTreeService } from './services/organization-tree-service.js';
import { makePlaceInTreeCommand } from './commands/set-parent.command.js';
import { makeSetCreditModeCommand } from './commands/set-credit-mode.command.js';
import { makeDeleteOrganizationCommand } from './commands/delete-organization.command.js';
import { makeCreateOrganizationCommand } from './commands/create-organization.command.js';
import { makeSetSalesChannelsCommand } from './commands/set-sales-channels.command.js';
import { assertCountryAvailable, assertSalesChannelsExist } from './services/organization-write-guards.js';
import { makeSetTaxIdScopeCommand } from './commands/set-tax-id-scope.command.js';
import { makeConvertToCompanyCommand } from './commands/convert-to-company.command.js';
import { makeChangeTaxIdCommand } from './commands/change-tax-id.command.js';
import type { OrganizationRoleCache } from './services/organization-role-cache.js';
import { TaxIdScopeService } from './services/tax-id-scope-service.js';
import { runOrganizationWrite, taxIdExistsRefusal } from './services/organization-write.js';
import { hideUnreachedParent, reachablePath, taxIdSharedAcrossTreesRefusal } from './services/organization-tree-service.js';
import { makeAdminPatchOrganizationCommand } from './commands/admin-patch-organization.command.js';
import { Organization, type OrganizationStatus } from './entities/organization.entity.js';
import { organizationInReach as organizationInReachPreHandler } from './organization-reach.js';
import { OrganizationRole } from './entities/organization-role.entity.js';
import { predefinedRoleIdOn } from './services/organization-role-store.js';
import { memberRoleRef } from './services/member-role-views.js';
import type { MemberRemovedProducer } from './workers/member-removed-worker.js';
import { organizationsProse, type OrganizationsTranslate } from './services/organizations-prose.js';
import {
  latestModerationSummaries,
  listModerationEvaluations,
  reasonLabeller,
  type ModuleTranslate,
} from './services/moderation-evaluation-reads.js';
import type { RequireAdminAnyFactory } from '@endora-commerce/platform/kernel';
import type { InvitationService } from './services/invitation-service.js';
import {
  SalesChannel,
  type AuditPort,
  type SalesChannelMembershipPort,
} from '@endora-commerce/platform/kernel';
import type {
  OrganizationModerationService} from './services/organization-moderation-service.js';
import { OrganizationStatusGuardError } from './services/organization-moderation-service.js';
import type {
  OrganizationRestrictionService} from './services/organization-restriction-service.js';
import {
  moderationHttpError as mapModerationError,
  restrictionHttpError as mapRestrictionError,
  statusGuardRefusal,
} from './services/organization-refusals.js';
import type { OrganizationEffectivePriceListsService } from './services/organization-effective-pricelists-service.js';
import type { OrganizationTaxIdValidationService } from './services/organization-tax-id-validation-service.js';
import { TAX_ID_RETRY_MAX_ATTEMPTS } from './registry-lookup/retry-schedule.js';
import { serializeTaxIdValidation } from './registry-lookup/validation-record.js';
import {
  approveOrganizationSchema,
  rejectOrganizationSchema,
  blockOrganizationSchema,
  unblockOrganizationSchema,
  replaceOrgRestrictionsSchema,
  patchOrgRestrictionsSchema,
  triggerVatValidationSchema,
} from './schemas/organization.js';
import { normalizeOrganizationName } from './services/normalize-name.js';
import type { RequireAdminFactory, SchemaExtensionReads } from '@endora-commerce/platform/kernel';

/**
 * Admin /admin/organizations — platform staff operations (003).
 */

const listQuerySchema = z.object({
  'filter[status]': z.enum(['pending_verification', 'active', 'blocked', 'rejected']).optional(),
  'filter[vatStatus]': z.enum(['vat_payer', 'vat_exempt', 'reverse_charge']).optional(),
  q: z.string().optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  // Feature 051 — personal (B2C) orgs are excluded by default; pass
  // `includePersonal=true` to see them (string compare — z.coerce.boolean would
  // treat the string "false" as true).
  includePersonal: z.string().optional(),
  // `specs/177-tax-id-scope/` — one kind only (the conversion screen's picker
  // asks for personal organizations); with `includePersonal=true`.
  'filter[isPersonal]': z.enum(['true', 'false']).optional(),
  // `specs/178-extensible-columns/` FR-051 — extension attributes on request.
  ...ExtensionsQuerySchema.shape,
  // Issue #1473 — the admin list screen's offset paging.
  ...adminOrganizationListPageQuerySchema.shape,
  // Issue #1903 — the custom fields marked as list filters, as JSON
  // (`specs/157-custom-fields-list-filters/contracts/list-filter-api.md` §1.2).
  customFieldFilters: customFieldFiltersQueryParamSchema,
});

/** The module ids `?extensions=` names, in order, or none. */
function requestedExtensions(raw: string | undefined): string[] {
  return raw === undefined ? [] : raw.split(',');
}

export interface AdminOrgsDeps {
  emFactory: () => EntityManager;
  requireAdmin: RequireAdminFactory;
  requireAdminAny: RequireAdminAnyFactory;
  invitationService: InvitationService;
  /**
   * `customer_accounts`' published read and its aggregate port (feature 075,
   * Phase C; `specs/186-aggregate-ports/` US3, issue #1822). Every member
   * endpoint below used to load, create and mutate that module's entity
   * directly; the writes are that module's Commands now — `customer_account.create`,
   * `.change_role`, `.set_subtree_rollup`, `.update_profile`, `.remove_member` —
   * run through the port a server-side caller uses, so both see one write
   * path. The `customer_account.admin_*` entries stay here, because the
   * operation they record is an admin edit on *this* module's member panel.
   *
   * With `customer_accounts` off the member endpoints fail closed. The module
   * is non-deactivatable, so that is a statement about direction rather than a
   * reachable state.
   */
  customerAccountRead: CustomerAccountReadPort;
  customerAccountCommandPort: Pick<
    CustomerAccountCommandPort,
    'create' | 'changeRole' | 'setSubtreeRollup' | 'updateProfile' | 'removeMember'
  >;
  /**
   * `specs/170-organization-roles/` WP-03 — the role every member answer names
   * (FR-008, FR-073); `customer_account.change_role` assigns a role under
   * `customers:manage` alone (FR-062).
   */
  organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
  auditLogService: AuditPort;
  /** Issue #3174 — asks a member whose address changed to prove the new one. */
  emailVerification: CustomerEmailVerificationPort;
  /** Queues the e-mail to a removed member (issue #3115). */
  memberRemoved: Pick<MemberRemovedProducer, 'enqueue'>;
  /** Optional — when provided, mounts the approve / reject / block / unblock endpoints. */
  moderationService?: OrganizationModerationService;
  /** Optional — when provided, mounts the restrictions admin endpoints (US4). */
  restrictionService?: OrganizationRestrictionService;
  /** Optional — when provided, mounts the applicable-price-lists endpoint (US5). */
  effectivePriceListsService?: OrganizationEffectivePriceListsService;
  /** Optional — when provided, mounts the VAT-validation endpoints (US7). */
  taxIdValidationService?: OrganizationTaxIdValidationService;
  /** Optional — when provided, mounts the org-addresses read endpoint used by the default-preferences panel. */
  addressService?: AddressServicePort;
  /**
   * Feature 055 — validates + merges custom-field values on org edit and exposes
   * them on read. The org module owns the write/audit; the value service only
   * validates (Principle XIV).
   */
  customFieldValues?: CustomFieldValuePort;
  /**
   * Issue #1903 — `custom_fields`' `customFieldListFilterPort`: the
   * Organization custom fields the admin list offers as filters, and a
   * request's filters as one condition. Absent, the list offers none and
   * refuses any it is sent.
   */
  customFieldListFilter?: Pick<CustomFieldListFilterPort, 'condition' | 'listFilterable'>;
  /**
   * Feature 056 — when provided, mounts the org-hierarchy endpoints
   * (assign/move parent, subtree/ancestors read, delete-with-children guard).
   * Tree mutations run through the Command Bus (Principle XIII).
   */
  treeService?: OrganizationTreeService;
  /** The Command Bus (Principle XIII): the tree, the admin create and the member role Commands. */
  commandBus: CommandBus;
  /**
   * Feature 154 — the kernel's audited channel-membership writer. When provided,
   * mounts the Organization's *Sales channels* endpoints, and — with
   * `commandBus` — the admin create, which assigns channels in its own
   * transaction.
   */
  salesChannelMembership?: Pick<
    SalesChannelMembershipPort,
    'replaceChannelsForEntity' | 'listChannelsForEntity'
  >;
  /** Feature 154 — validates the country of an Organization an operator creates. */
  dictionaryValidator?: DictionaryValidator;
  /**
   * Issue #698 — the sales-representative visibility rule every `/:id` route
   * answers by (`organizationInReach` below): this module's one
   * `organizationSalesRepScopePort`, built with the roll-up deps (#108).
   */
  salesRepScope: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>;
  /**
   * `specs/177-tax-id-scope/` — the role cache entry a conversion drops and
   * announces after it commits: role management now applies to the
   * Organization. Absent: nothing is cached to drop.
   */
  roleCache?: Pick<OrganizationRoleCache, 'dropAndAnnounce'>;
  /**
   * `specs/178-extensible-columns/` FR-051 — the platform's extension-attribute
   * reader. `organizations` is an extensible host: an installed module may
   * declare `x_<module>_*` columns on its table, and the detail and list reads
   * attach them when the request names that module in `?extensions=`. Optional
   * so a composition without it serves the reads unchanged; the platform
   * registers it in every composition it builds.
   */
  schemaExtensionReads?: SchemaExtensionReads;
  /**
   * Issue #629 (#86) — this module's bundle, for the status labels the
   * moderation status refusal names in the reader's language. Absent, the
   * English labels.
   */
  translate?: OrganizationsTranslate;
  /**
   * `specs/188-policy-points/` FR-041 — any module's bundle, through
   * `adminI18nService`: a moderation reason is labelled by the module that
   * emitted its code — a deployment's rule, a granted package's, or this
   * module's own. Absent, the queue and the history answer the codes.
   */
  translateModule?: ModuleTranslate;
}

export async function registerOrganizationsAdminRoutes(
  app: FastifyInstance,
  deps: AdminOrgsDeps,
): Promise<void> {
  const {
    requireAdmin,
    requireAdminAny,
    emFactory,
    invitationService,
  } = deps;
  const moderationService = deps.moderationService;
  const restrictionService = deps.restrictionService;
  const effectivePriceListsService = deps.effectivePriceListsService;
  const taxIdValidationService = deps.taxIdValidationService;
  const customFieldValues = deps.customFieldValues;
  const customFieldListFilter = deps.customFieldListFilter;

  const customersRead = requireAdminAny(['customers:read', 'customers:manage']);

  /**
   * Issue #1903 — the list's custom-field filters as one condition, or `null`
   * when none is asked for. A field the list does not offer — or any field,
   * without the port — is refused as 400 `CUSTOM_FIELD_FILTER_UNAVAILABLE`
   * naming it; an operator that does not apply is the port's ZodError, 400.
   */
  const customFieldCondition = async (
    filters: CustomFieldFilters | undefined,
  ): Promise<CustomFieldListFilterCondition | null> => {
    if (filters === undefined || Object.keys(filters).length === 0) return null;
    try {
      if (!customFieldListFilter) throw customFieldFilterUnavailable(Object.keys(filters));
      return await customFieldListFilter.condition('organization', filters);
    } catch (error) {
      if (isCustomFieldFilterUnavailableFailure(error)) {
        throw new HttpError(400, ERROR_CODES.CUSTOM_FIELD_FILTER_UNAVAILABLE, error.message, {
          key: error.keys[0] ?? '',
          keys: [...error.keys],
        });
      }
      throw error;
    }
  };

  /**
   * Issue #629 (#86) — a moderation failure as its HTTP refusal. The status
   * guard's sentence names both statuses by their labels in the language the
   * response is answered in, which only the request knows.
   */
  const moderationRefusal = async (err: unknown, request: FastifyRequest): Promise<HttpError> => {
    if (!(err instanceof OrganizationStatusGuardError)) return mapModerationError(err);
    const language = await request.responseLanguage();
    const label = (status: OrganizationStatus) =>
      organizationsProse(deps.translate, `status.${status}`, language);
    return statusGuardRefusal(err, await label(err.currentStatus), await label(err.requiredStatus));
  };

  /**
   * Issue #698 — every `/:id` route here answers only for an Organization the
   * acting administrator may see; the rule, and why it is not the tenant
   * reach, are on {@link organizationInReachPreHandler}. Shared since #856 with
   * `routes.sales-reps.ts`, so the two files cannot answer by two rules.
   */
  const organizationInReach = organizationInReachPreHandler({
    emFactory,
    salesRepScope: deps.salesRepScope,
    param: 'id',
  });
  // `specs/192-organization-merge/` FR-052 — the detail answers an archived
  // (merged) Organization, with its survivor's id; every other route 404s it.
  const organizationOrArchivedInReach = organizationInReachPreHandler({
    emFactory,
    salesRepScope: deps.salesRepScope,
    param: 'id',
    allowMerged: true,
  });

  /**
   * `specs/178-extensible-columns/` FR-051, FR-052 — attach the requested
   * modules' extension attributes to records this route already authorised.
   * Without the parameter the records are returned as they are, so the
   * response is byte-identical to a platform without the feature; with it,
   * every record carries `extensions`, holding only the modules that declare
   * this host with `adminReads` and are present (one query per module).
   */
  const withExtensions = async <T extends AdminOrganization>(
    em: EntityManager,
    orgs: readonly Organization[],
    serialized: T[],
    requested: readonly string[],
  ): Promise<T[]> => {
    if (requested.length === 0) return serialized;
    const attributes =
      deps.schemaExtensionReads === undefined
        ? new Map<string, Record<string, unknown>>()
        : await deps.schemaExtensionReads.attach(em, 'organizations', orgs, requested);
    return serialized.map((record, index) => ({ ...record, extensions: attributes.get(orgs[index]!.id) ?? {} }));
  };

  /** A member as the operator's screens show it: its role, not the legacy enum (FR-008, FR-073). */
  const memberDetail = async (member: CustomerAccountRecord, language: string): Promise<AdminOrganizationMember> =>
    serializeMemberDetail(member, await memberRoleRef(deps.organizationRoles, member, language));

  /** The member as it is after a Command changed it. */
  const reloadMember = async (organizationId: string, customerAccountId: string): Promise<CustomerAccountRecord> => {
    const updated = await deps.customerAccountRead.findInOrganization(customerAccountId, organizationId, {
      activeOnly: true,
    });
    if (!updated) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
    return updated;
  };

  /**
   * Feature 175 (FR-018) — a new member's custom-field bag, validated as a
   * merge onto an empty account so a `required` definition is enforced at
   * creation. `{}` without the value port, as before the feature.
   */
  const validatedCustomerValues = async (
    values: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown>> => {
    if (!customFieldValues) return {};
    try {
      return await customFieldValues.validateAndMerge('customer', {}, values ?? {});
    } catch (err) {
      if (isCustomFieldValidationFailure(err)) {
        throw new HttpError(
          422,
          ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
          'One or more custom fields are invalid.',
          err.errors.map((e) => ({ path: e.field, issue: e.message })),
        );
      }
      throw err;
    }
  };

  const assertVersion = (current: Date, expectedIso?: string): void => {
    if (!expectedIso) return;
    const expected = new Date(expectedIso);
    if (Number.isNaN(expected.getTime()) || current.getTime() !== expected.getTime()) {
      throw new HttpError(
        409,
        ERROR_CODES.VERSION_CONFLICT,
        'Record was modified by another request. Refresh and retry.',
      );
    }
  };

  /** D-260 — refuses unless the acting administrator is unscoped (`mode === 'all'`). */
  const assertUnscoped = (message: string): void => {
    const ctx = getTenantContext();
    if (!ctx || ctx.mode !== 'all') throw new HttpError(403, ERROR_CODES.FORBIDDEN, message);
  };

  // ── Tax-ID scope (`specs/177-tax-id-scope/`, FR-014 … FR-017) ──────────────
  // A static segment, registered before the `/:id` routes. The code alone is
  // not enough: the scope is installation-wide, so a scoped administrator —
  // whose reach is a subset of the installation — is refused (D-260's idiom).
  const taxIdScopes = new TaxIdScopeService(emFactory);
  const manageTaxIdScope = requireAdmin('organizations:manage-tax-id-scope');
  const taxIdScopeResponse = async (): Promise<AdminTaxIdScopeResponse> => {
    const status = await taxIdScopes.status();
    return {
      data: {
        scope: status.scope,
        updatedAt: status.updatedAt.toISOString(),
        updatedByAdminUserId: status.updatedByAdminUserId,
        sharedTaxIdCount: status.sharedTaxIdCount,
        enforcement: status.enforcement,
      },
    };
  };
  const unscopedMessage = 'Only a platform administrator can read or change the tax-ID scope.';

  app.get('/api/v1/admin/organizations/tax-id-scope', { preHandler: manageTaxIdScope }, async () => {
    assertUnscoped(unscopedMessage);
    return taxIdScopeResponse();
  });

  app.put(
    '/api/v1/admin/organizations/tax-id-scope',
    { preHandler: manageTaxIdScope, schema: { body: adminTaxIdScopeSetBodySchema } },
    async (request) => {
      assertUnscoped(unscopedMessage);
      const body = adminTaxIdScopeSetBodySchema.parse(request.body);
      await runOrganizationWrite(deps.commandBus, makeSetTaxIdScopeCommand({ scopes: taxIdScopes }, { scope: body.scope }));
      return taxIdScopeResponse();
    },
  );

  // Issue #1903 — the Organization custom fields the list offers as filters
  // (`specs/157-custom-fields-list-filters/`). A static path, so it is never
  // read as an Organization id.
  app.get('/api/v1/admin/organizations/custom-field-filters', { preHandler: customersRead }, async () => ({
    data: (await customFieldListFilter?.listFilterable('organization')) ?? [],
  }));

  app.get(
    '/api/v1/admin/organizations',
    { preHandler: customersRead, config: { request: { query: listQuerySchema } } },
    async (request): Promise<AdminOrganizationListResponse> => {
      const query = listQuerySchema.parse(request.query);
      const em = emFactory();
      // Issue #305 (owner ruling 2026-11-07) — the list narrows to the reach
      // rule the `/:id` routes answer by, so no row opens a 404. `Organization`
      // is global, so it is filtered explicitly on its own key; a platform
      // administrator's fragment is empty.
      const where: Record<string, unknown> = { deletedAt: null, ...orgScopeWhere('id') };
      // Feature 051 — exclude personal (B2C) orgs from the B2B admin list by default.
      if (query.includePersonal !== 'true') where['isPersonal'] = false;
      else if (query['filter[isPersonal]']) where['isPersonal'] = query['filter[isPersonal]'] === 'true';
      if (query['filter[status]']) where['status'] = query['filter[status]'];
      if (query['filter[vatStatus]']) where['vatStatus'] = query['filter[vatStatus]'];
      if (query.q) {
        // Feature 026 US8 — diacritic-insensitive search via the
        // denormalized `nameSearch` column populated by the
        // @BeforeCreate / @BeforeUpdate hooks on the Organization
        // entity. Falls back to taxId ILIKE so admins can also paste a
        // tax-id fragment.
        const normalized = normalizeOrganizationName(query.q);
        // Stored tax IDs are normalised (`specs/177-tax-id-scope/` OD-11), so
        // the tax-ID branch matches the normalised text.
        const taxIdText = normalizeTaxId(query.q);
        where['$or'] = [
          { nameSearch: { $ilike: `%${escapeLikePattern(normalized)}%` } },
          ...(taxIdText ? [{ taxId: { $ilike: `%${escapeLikePattern(taxIdText)}%` } }] : []),
        ];
      }
      // Issue #1903 — the custom-field filters: an id sub-select over
      // `organizations`, ANDed with the reach fragment above (never assigned
      // to `where.id`, which that fragment may hold), so it narrows the
      // reachable set and never widens it. `findAndCount` applies it to the
      // page and the total alike.
      const custom = await customFieldCondition(query.customFieldFilters);
      if (custom) where['$and'] = [{ id: { $in: raw(`(${custom.sql})`, [...custom.params]) } }];
      // Issue #1473 — an offset page and the total across all of them, for the
      // list screen's pager. `pageSize` falls back to `limit`, so a caller that
      // names neither (the pickers) keeps its one first page. `id` breaks a
      // `createdAt` tie, or a page boundary could repeat a row and skip another.
      const pageSize = query.pageSize ?? query.limit;
      const [orgs, total] = await em.findAndCount(Organization, where, {
        limit: pageSize,
        offset: (query.page - 1) * pageSize,
        orderBy: { createdAt: 'desc', id: 'desc' },
      });
      // `specs/188-policy-points/` FR-040, FR-044 — a pending Organization
      // carries its latest moderation evaluation (or `null`: none recorded),
      // read with one query for the page's pending rows, which the `where`
      // above has already narrowed to the caller's reach.
      const pendingIds = orgs.filter((org) => org.status === 'pending_verification').map((org) => org.id);
      const summaries =
        pendingIds.length > 0
          ? await latestModerationSummaries(
              em,
              pendingIds,
              reasonLabeller(deps.translateModule, await request.responseLanguage()),
            )
          : new Map<string, OrganizationModerationSummary>();
      const reaches = await orgScopeTest();
      const data = await withExtensions(
        em,
        orgs,
        orgs.map((org) => serializeOrg(org, reaches)),
        requestedExtensions(query.extensions),
      );
      return {
        data: data.map((item) =>
          item.status === 'pending_verification' ? { ...item, moderation: summaries.get(item.id) ?? null } : item,
        ),
        meta: { page: query.page, pageSize, total },
        pagination: { cursor: null, hasMore: query.page * pageSize < total, limit: pageSize },
      };
    },
  );

  /**
   * `specs/188-policy-points/` FR-040 — an Organization's moderation history:
   * the latest ten evaluations, newest first, each with its verdict, reasons
   * (labelled in the reader's language), failed and skipped rules, trigger
   * and input digest. Under the list's read code and the Organization reach.
   */
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/moderation-evaluations',
    { preHandler: [customersRead, organizationInReach] },
    async (request): Promise<ModerationEvaluationListResponse> => {
      assertOrganizationIdShape(request.params.id);
      const items = await listModerationEvaluations(
        emFactory(),
        request.params.id,
        reasonLabeller(deps.translateModule, await request.responseLanguage()),
      );
      return { items };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id',
    { preHandler: [customersRead, organizationOrArchivedInReach], config: { request: { query: ExtensionsQuerySchema } } },
    async (request): Promise<{ data: AdminOrganizationDetail }> => {
      const { extensions } = ExtensionsQuerySchema.parse(request.query);
      const em = emFactory();
      if (!isUuidShape(request.params.id)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const org = await em.findOne(Organization, {
        id: request.params.id,
        $or: [{ deletedAt: null }, { mergedIntoOrganizationId: { $ne: null } }],
      });
      if (!org) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const members = await deps.customerAccountRead.listByOrganization(org.id, {
        activeOnly: true,
      });
      const language = await request.responseLanguage();
      // The two predefined roles, so the member role select can offer
      // Administrator and Member to an operator who may assign roles
      // (`customers:manage`, FR-062) but not read the role list
      // (`contracts/operator-api.md` §5; WP-03, additive).
      const predefinedRoles = await Promise.all(
        (['administrator', 'member'] as const).map(async (kind) =>
          memberRoleRef(
            deps.organizationRoles,
            { organizationId: org.id, organizationRoleId: await predefinedRoleIdOn(em, org.id, kind) },
            language,
          ),
        ),
      );
      const [data] = await withExtensions<AdminOrganizationDetail>(
        em,
        [org],
        [
          {
            ...serializeOrg(org, await orgScopeTest()),
            members: await Promise.all(members.map((member) => memberDetail(member, language))),
            predefinedRoles,
          },
        ],
        requestedExtensions(extensions),
      );
      return { data: data! };
    },
  );

  // Org-owned addresses (with ids) — the Organization detail's address book and
  // the default-preferences panel's billing/shipping address pickers.
  if (deps.addressService) {
    const addressService = deps.addressService;
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/addresses',
      { preHandler: [customersRead, organizationInReach] },
      async (request) => {
        const rows = await addressService.list(request.params.id);
        return { data: rows.map(serializeAddress) };
      },
    );

    // Issue #1294 — an operator edits the address book the storefront uses, through the same port:
    // its rules (one default per kind, the country, the soft delete) and its audited Commands.
    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/addresses',
      { preHandler: [requireAdmin('customers:manage'), organizationInReach], schema: { body: createAddressRequestSchema } },
      async (request, reply) => {
        const { phone, isDefault, ...body } = createAddressRequestSchema.parse(request.body);
        const address = await addressService.createAddress(request.params.id, {
          ...body,
          ...(phone !== undefined ? { phone } : {}),
          ...(isDefault !== undefined ? { isDefault } : {}),
        });
        reply.status(201);
        return { data: serializeAddress(address) };
      },
    );

    app.patch<{ Params: { id: string; addressId: string } }>(
      '/api/v1/admin/organizations/:id/addresses/:addressId',
      { preHandler: [requireAdmin('customers:manage'), organizationInReach], schema: { body: adminUpdateAddressRequestSchema } },
      async (request) => {
        const { expectedUpdatedAt, ...changes } = adminUpdateAddressRequestSchema.parse(request.body);
        const address = await addressService.updateAddress(
          request.params.id,
          request.params.addressId,
          Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)),
          expectedUpdatedAt !== undefined ? { expectedUpdatedAt: new Date(expectedUpdatedAt) } : {},
        );
        return { data: serializeAddress(address) };
      },
    );

    app.delete<{ Params: { id: string; addressId: string } }>(
      '/api/v1/admin/organizations/:id/addresses/:addressId',
      { preHandler: [requireAdmin('customers:manage'), organizationInReach] },
      async (request, reply) => {
        await addressService.deleteAddress(request.params.id, request.params.addressId);
        return reply.status(204).send();
      },
    );
  }

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id',
    {
      preHandler: [requireAdmin('customers:manage'), organizationInReach],
      schema: { body: adminPatchOrganizationRequestSchema },
    },
    async (request) => {
      const body = adminPatchOrganizationRequestSchema.parse(request.body);
      // `specs/193-admin-form-extensions/` FR-013 — `extensions` is the slot
      // fields' values, handed to the Command's hooks unchanged.
      const { customFieldValues: patchValues, expectedUpdatedAt, extensions, ...changes } = body;
      // One Command, `organization.admin_patch`: the version check, the column
      // changes and the custom-field merge on one transaction, with the one
      // audit entry this edit has always recorded — naming what changed, never
      // a value (D-288, #470 O-2). The merge is the step
      // `organizationCommandPort.setCustomFieldValues` runs, so the two writes of the bag
      // cannot drift. Feature 055 — the value service only validates; this
      // module owns the write (Principle XIV).
      const valueService = customFieldValues;
      const mergeCustomFieldValues =
        patchValues !== undefined && valueService
          ? async (current: Record<string, unknown>): Promise<Record<string, unknown>> => {
              try {
                return await valueService.validateAndMerge('organization', current, patchValues);
              } catch (err) {
                // Narrowed structurally rather than by `instanceof`: the
                // constructor is a file in `custom_fields`' directory, and the
                // guard is what `@endora-commerce/contracts` publishes in its
                // place. `customFieldValueService` is a gated port, so this
                // re-throws anything that is not the validation failure — a
                // `ModuleDisabledError` included.
                if (isCustomFieldValidationFailure(err)) {
                  throw new HttpError(
                    422,
                    ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
                    'One or more custom fields are invalid.',
                    err.errors.map((e) => ({ path: e.field, issue: e.message })),
                  );
                }
                throw err;
              }
            }
          : undefined;
      const org = await deps.commandBus.run(
        makeAdminPatchOrganizationCommand({
          organizationId: request.params.id,
          changes,
          assertCurrent: (current) => assertVersion(current.updatedAt, expectedUpdatedAt),
          mergeCustomFieldValues,
          extensions,
        }),
      );
      return { data: serializeOrg(org, await orgScopeTest()) };
    },
  );

  // ── Sales channels (feature 154) ───────────────────────────────────────
  // The stores an Organization's members may sign in and shop on, managed from
  // the Organization's own page, and the admin create that chooses them.
  // `specs/154-sales-channel-access/contracts/admin-api-and-ui.md` §2–§3.

  if (deps.salesChannelMembership) {
    const membership = deps.salesChannelMembership;

    /**
     * The assignment and every channel it may hold — inactive ones included and
     * flagged, since an Organization may be assigned to one and a form that
     * could not show it would drop it on the next save. Answered here, behind
     * this module's read codes, so the panel needs no `sales_channels:read`:
     * the delivery-methods precedent (`/api/v1/admin/delivery-methods/sales-channels`).
     */
    const channelOptions = async (
      em: EntityManager,
    ): Promise<OrganizationSalesChannelsResponse['data']['options']> =>
      (await em.find(SalesChannel, {}, { orderBy: { code: 'asc' } })).map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        active: c.active,
        systemDefault: c.systemDefault,
        defaultCurrency: c.defaultCurrency,
      }));

    const channelAssignmentOf = async (
      em: EntityManager,
      organizationId: string,
    ): Promise<OrganizationSalesChannelsResponse['data']> => {
      const [assigned, options] = await Promise.all([
        membership.listChannelsForEntity('organization', organizationId),
        channelOptions(em),
      ]);
      return {
        organizationId,
        assignedSalesChannelIds: assigned.map((c) => c.id).sort(),
        options,
      };
    };

    /**
     * The Organization, when it exists. Who may reach it (issue #515) is the
     * route's `organizationInReach` preHandler, as on every `/:id` route here
     * (#698).
     */
    const requireOrganization = async (em: EntityManager, id: string): Promise<Organization> => {
      if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      const org = await em.findOne(Organization, { id, deletedAt: null });
      if (!org) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      return org;
    };

    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/sales-channels',
      { preHandler: [customersRead, organizationInReach] },
      async (request) => {
        const em = emFactory();
        await requireOrganization(em, request.params.id);
        return { data: await channelAssignmentOf(em, request.params.id) };
      },
    );

    /**
     * Replace the whole set: `organization.sales_channels.set`, the Command
     * `organizationCommandPort.setSalesChannels` runs too
     * (`specs/186-aggregate-ports/` T029, research R-16.1). The kernel's
     * membership writer enlists in the Command's transaction — one
     * `sales_channel.membership.changed` entry per membership added or
     * removed, with the acting admin, beside the Command's own `organization`
     * entry — and drops the access cache after the commit, so the
     * Organization's next request is decided on the new set. The same set
     * again is a no-op that records nothing.
     */
    app.put<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/sales-channels',
      {
        preHandler: [requireAdmin('customers:manage'), organizationInReach],
        schema: { body: OrganizationSalesChannelsUpdateBodySchema },
      },
      async (request) => {
        const body = OrganizationSalesChannelsUpdateBodySchema.parse(request.body);
        await deps.commandBus.run(
          makeSetSalesChannelsCommand(
            { membership },
            { organizationId: request.params.id, salesChannelIds: body.salesChannelIds },
          ),
        );
        return { data: await channelAssignmentOf(emFactory(), request.params.id) };
      },
    );

    if (deps.commandBus) {
      const commandBus = deps.commandBus;
      const dictionaryValidator = deps.dictionaryValidator;

      // The options of the *New organization* form's *Sales channels* field,
      // before there is an Organization to ask about. Gated on the create's own
      // code: the form is its only reader. A static segment, so it is matched
      // ahead of `/:id`.
      app.get(
        '/api/v1/admin/organizations/sales-channel-options',
        { preHandler: requireAdmin('customers:manage') },
        async () => ({ data: await channelOptions(emFactory()) }),
      );

      app.post(
        '/api/v1/admin/organizations',
        {
          preHandler: requireAdmin('customers:manage'),
          schema: { body: AdminOrganizationCreateBodySchema },
        },
        async (request, reply) => {
          // `specs/193-admin-form-extensions/` FR-013 — `extensions` is the
          // slot fields' values, handed to the Command's hooks unchanged.
          const { extensions, ...body } = AdminOrganizationCreateBodySchema.parse(request.body);
          // `specs/177-tax-id-scope/` FR-018 — naming a parent is parentage, the
          // tenancy graph: an unscoped administrator only (D-260, as the parent
          // route below).
          if (body.parentId !== undefined) assertUnscoped('Only a platform administrator can create an organization under a parent.');
          await assertCountryAvailable(dictionaryValidator, body.registeredAddress.country);
          await assertSalesChannelsExist(emFactory(), body.salesChannelIds);
          const org = await runOrganizationWrite(
            commandBus,
            makeCreateOrganizationCommand(
              {
                membership,
                ...(deps.treeService ? { tree: deps.treeService } : {}),
                ...(customFieldValues ? { customFieldValues } : {}),
              },
              body,
              extensions ? { extensions } : {},
            ),
            () => taxIdExistsRefusal(),
          );
          reply.status(201);
          return { data: serializeOrg(org, await orgScopeTest()) };
        },
      );
    }
  }

  // ── Personal → company conversion (`specs/177-tax-id-scope/`, FR-030 … FR-041) ──
  // The gate is the preHandler (`module-admin-surfaces.md` item 3); the VAT
  // validation, when asked for, runs after the conversion committed and never
  // rolls it back (D-290 / OD-2). No reverse route exists (FR-041).
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/convert-to-company',
    {
      preHandler: [
        requireAdmin('organizations:convert-to-company'),
        organizationInReach,
        // `validateTaxId` runs a VAT validation, a `customers:manage` write
        // (`POST …/vat-validations`); the conversion code alone does not
        // carry it (review finding 6).
        async (request, reply) => {
          if ((request.body as { validateTaxId?: unknown } | undefined)?.validateTaxId === true) {
            await requireAdmin('customers:manage')(request, reply);
          }
        },
      ],
      schema: { body: adminOrganizationConvertToCompanyBodySchema },
    },
    async (request) => {
      if (!isUuidShape(request.params.id)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const { validateTaxId, ...input } = adminOrganizationConvertToCompanyBodySchema.parse(request.body);
      await assertCountryAvailable(deps.dictionaryValidator, input.registeredAddress.country);
      const org = await runOrganizationWrite(
        deps.commandBus,
        makeConvertToCompanyCommand(
          { accounts: deps.customerAccountRead },
          { organizationId: request.params.id, input },
        ),
        () => taxIdExistsRefusal(),
      );
      // The conversion has committed; a cache that cannot be dropped is the
      // role cache's own expiry to repair, not a failed request (review finding 7).
      await deps.roleCache?.dropAndAnnounce(org.id).catch((err: unknown) => {
        request.log.warn({ err, organizationId: org.id }, 'organizations: role cache not dropped after a conversion');
      });
      let vatValidation: { outcome: string; provider: string | null } | null = null;
      if (validateTaxId && taxIdValidationService) {
        try {
          const result = await taxIdValidationService.trigger(org.id, {
            providerHint: 'auto',
            actorAdminUserId: resolveAdminUserId(request),
          });
          vatValidation = { outcome: result.record.outcome, provider: result.record.provider ?? null };
        } catch (err) {
          request.log.warn({ err, organizationId: org.id }, 'organizations: VAT validation after a conversion failed');
          vatValidation = { outcome: 'failed', provider: null };
        }
      }
      const fresh = await emFactory().findOneOrFail(Organization, { id: org.id });
      return { data: serializeOrg(fresh, await orgScopeTest()), vatValidation };
    },
  );

  // ── Tax-ID correction (issue #1040, follow-up to `specs/177-tax-id-scope/`) ──
  // A live company's tax ID, corrected in place. The gate is the preHandler
  // (`module-admin-surfaces.md` item 3); the VAT validation, when asked for,
  // runs after the change committed and never rolls it back (D-290 / OD-2).
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/change-tax-id',
    {
      preHandler: [
        requireAdmin('organizations:change-tax-id'),
        organizationInReach,
        // As the conversion: `validateTaxId` runs a VAT validation, a
        // `customers:manage` write the change-tax-id code alone does not carry.
        async (request, reply) => {
          if ((request.body as { validateTaxId?: unknown } | undefined)?.validateTaxId === true) {
            await requireAdmin('customers:manage')(request, reply);
          }
        },
      ],
      schema: { body: adminOrganizationChangeTaxIdBodySchema },
    },
    async (request) => {
      const { validateTaxId, ...input } = adminOrganizationChangeTaxIdBodySchema.parse(request.body);
      const { organization, changed } = await runOrganizationWrite(
        deps.commandBus,
        makeChangeTaxIdCommand({ organizationId: request.params.id, input }),
        () => taxIdExistsRefusal(),
      );
      let vatValidation: { outcome: string; provider: string | null } | null = null;
      if (validateTaxId && taxIdValidationService) {
        try {
          const result = await taxIdValidationService.trigger(organization.id, {
            providerHint: 'auto',
            actorAdminUserId: resolveAdminUserId(request),
          });
          vatValidation = { outcome: result.record.outcome, provider: result.record.provider ?? null };
        } catch (err) {
          request.log.warn({ err, organizationId: organization.id }, 'organizations: VAT validation after a tax-ID change failed');
          vatValidation = { outcome: 'failed', provider: null };
        }
      }
      const fresh = await emFactory().findOneOrFail(Organization, { id: organization.id });
      return { data: serializeOrg(fresh, await orgScopeTest()), changed, vatValidation };
    },
  );

  // ── Moderation lifecycle (feature 026) ─────────────────────────────────
  // Approve / Reject / Block / Unblock. Mounted only when the moderation
  // service was wired (composition root passes it in).

  if (moderationService) {
    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/approve',
      {
        preHandler: [requireAdmin('customers:manage'), organizationInReach],
        schema: { body: approveOrganizationSchema },
      },
      async (request) => {
        const body = approveOrganizationSchema.parse(request.body);
        try {
          const org = await moderationService.approve(request.params.id, {
            expectedVersion: body.expectedVersion,
          });
          return { data: serializeOrg(org, await orgScopeTest()) };
        } catch (err) {
          throw await moderationRefusal(err, request);
        }
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/reject',
      {
        preHandler: [requireAdmin('customers:manage'), organizationInReach],
        schema: { body: rejectOrganizationSchema },
      },
      async (request) => {
        const body = rejectOrganizationSchema.parse(request.body);
        try {
          const org = await moderationService.reject(request.params.id, {
            expectedVersion: body.expectedVersion,
            reason: body.reason,
            notifyCustomerEmail: body.notifyCustomerEmail,
          });
          return { data: serializeOrg(org, await orgScopeTest()) };
        } catch (err) {
          throw await moderationRefusal(err, request);
        }
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/block',
      {
        preHandler: [requireAdmin('customers:manage'), organizationInReach],
        schema: { body: blockOrganizationSchema },
      },
      async (request) => {
        const body = blockOrganizationSchema.parse(request.body);
        try {
          const org = await moderationService.block(request.params.id, {
            expectedVersion: body.expectedVersion,
            reason: body.reason ?? null,
          });
          return { data: serializeOrg(org, await orgScopeTest()) };
        } catch (err) {
          throw await moderationRefusal(err, request);
        }
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/unblock',
      {
        preHandler: [requireAdmin('customers:manage'), organizationInReach],
        schema: { body: unblockOrganizationSchema },
      },
      async (request) => {
        const body = unblockOrganizationSchema.parse(request.body);
        try {
          const org = await moderationService.unblock(request.params.id, {
            expectedVersion: body.expectedVersion,
          });
          return { data: serializeOrg(org, await orgScopeTest()) };
        } catch (err) {
          throw await moderationRefusal(err, request);
        }
      },
    );
  }

  // ── Restrictions (feature 026 US4) ─────────────────────────────────────
  // Per-Organization allow-lists for payment methods, delivery methods, and
  // assigned warehouses. Empty allow-list ⇒ platform defaults apply.
  if (restrictionService) {
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/restrictions',
      { preHandler: [requireAdmin('customers:manage'), organizationInReach] },
      async (request) => {
        assertOrganizationIdShape(request.params.id);
        const data = await restrictionService
          .readAllowLists(request.params.id)
          .catch(rethrowOrganizationNotFound);
        return { data };
      },
    );

    app.put<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/restrictions',
      {
        preHandler: [requireAdmin('customers:manage'), organizationInReach],
        schema: { body: replaceOrgRestrictionsSchema },
      },
      async (request) => {
        const body = replaceOrgRestrictionsSchema.parse(request.body);
        try {
          const data = await restrictionService.replaceAllowLists(request.params.id, body);
          return { data };
        } catch (err) {
          throw mapRestrictionError(err);
        }
      },
    );

    const patchRoute = (
      url: string,
      kind: 'payment_method' | 'delivery_method' | 'warehouse',
    ): void => {
      app.patch<{ Params: { id: string } }>(
        url,
        {
          preHandler: [requireAdmin('customers:manage'), organizationInReach],
          schema: { body: patchOrgRestrictionsSchema },
        },
        async (request) => {
          const body = patchOrgRestrictionsSchema.parse(request.body);
          try {
            const data = await restrictionService.patchAllowList(request.params.id, kind, body);
            return { data };
          } catch (err) {
            throw mapRestrictionError(err);
          }
        },
      );
    };

    patchRoute('/api/v1/admin/organizations/:id/restrictions/payment-methods', 'payment_method');
    patchRoute('/api/v1/admin/organizations/:id/restrictions/delivery-methods', 'delivery_method');
    patchRoute('/api/v1/admin/organizations/:id/restrictions/warehouses', 'warehouse');
  }

  // ── Applicable Price Lists (feature 026 US5) ────────────────────────────
  // Read-only panel showing every Price List currently applicable to the
  // Organization, each tagged with the reasons it applies.
  if (effectivePriceListsService) {
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/applicable-price-lists',
      { preHandler: [requireAdmin('customers:manage'), organizationInReach] },
      async (request) => {
        const items = await effectivePriceListsService.listApplicable(request.params.id);
        return { items };
      },
    );
  }

  // ── VAT validation (feature 026 US7) ────────────────────────────────────
  // History list + trigger-now endpoints. Provider outage always degrades
  // to `outcome: 'deferred'` rather than HTTP 5xx — the org save never
  // fails because of a third-party hiccup.
  if (taxIdValidationService) {
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/vat-validations',
      { preHandler: [requireAdmin('customers:manage'), organizationInReach] },
      async (request) => {
        const items = await taxIdValidationService.listForOrganization(request.params.id);
        // Feature 173 — typed by `organizationTaxIdValidationRecordSchema`, with
        // where the row came from, a registration row's registry snapshot and
        // submitted values, and the divergence computed on read (research R-14).
        return { items: items.map(serializeTaxIdValidation) };
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/vat-validations',
      {
        preHandler: [requireAdmin('customers:manage'), organizationInReach],
        schema: { body: triggerVatValidationSchema },
      },
      async (request) => {
        const body = triggerVatValidationSchema.parse(request.body ?? {});
        assertOrganizationIdShape(request.params.id);
        const result = await taxIdValidationService
          .trigger(request.params.id, {
            providerHint: body.providerHint,
            applyAutoFill: body.applyAutoFill,
            actorAdminUserId: resolveAdminUserId(request),
          })
          .catch(rethrowOrganizationNotFound);
        return {
          ...serializeTaxIdValidation(result.record),
          organization: result.organization,
        };
      },
    );
  }

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/members/invite',
    {
      preHandler: [requireAdmin('customers:manage'), organizationInReach],
      schema: { body: inviteMemberToRoleRequestSchema },
    },
    async (request, reply) => {
      const body = inviteMemberToRoleRequestSchema.parse(request.body);
      const em = emFactory();
      // The Organization must be one the operator can see; the invitation
      // Command then audits against it, naming the operator (FR-065).
      if (!isUuidShape(request.params.id)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const org = await em.findOne(Organization, { id: request.params.id, deletedAt: null });
      if (!org) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const result = await invitationService.invite(
        { organizationId: org.id, customerAccountId: null },
        { email: body.email, ...(body.roleId ? { roleId: body.roleId } : {}) },
        // The operator sees every Organization: an address already in use elsewhere is refused.
        { refuseAddressOfAnotherOrganization: true, onCompanyChannel: true },
      );
      reply.status(201);
      return {
        data: {
          invitationId: result.invitation.id,
          expiresAt: result.invitation.expiresAt.toISOString(),
        },
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/members',
    {
      preHandler: [requireAdmin('customers:manage'), organizationInReach],
      schema: { body: adminDirectMemberToRoleRequestSchema },
    },
    async (request, reply) => {
      const em = emFactory();
      const body = adminDirectMemberToRoleRequestSchema.parse(request.body);
      if (!isUuidShape(request.params.id)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const org = await em.findOne(Organization, { id: request.params.id, deletedAt: null });
      if (!org) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      // Feature 051 — a personal (B2C) org is single-member; no direct add.
      if (org.isPersonal) {
        // Issue #629 (#86) — the organization refuses a well-formed request: a
        // code of its own, the token naming the action.
        throw new HttpError(
          422,
          ERROR_CODES.ORGANIZATION_PERSONAL,
          'A personal (individual) organization cannot have additional members.',
          { code: 'add_member', organizationId: org.id, organizationName: org.name },
        );
      }
      // The role named — a role of this Organization, `404` for any other
      // (FR-005) — else its *Member* role (`specs/170-organization-roles/`
      // WP-03, FR-062).
      const role = body.roleId
        ? await em.findOne(OrganizationRole, { id: body.roleId, organizationId: org.id })
        : await em.findOne(OrganizationRole, { id: await predefinedRoleIdOn(em, org.id, 'member'), organizationId: org.id });
      if (!role) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization role not found.');
      }
      // Feature 175 (FR-018) — the member's values, validated with the
      // administrator's rules **before** the account write, so a refusal
      // creates nothing; `customer_accounts` stores the result as given.
      const memberValues = await validatedCustomerValues(body.customFieldValues);
      // The duplicate check and the argon2 hash both moved to the owner's side
      // of the port with the write; `create` raises the same 409
      // `EMAIL_ALREADY_REGISTERED`.
      // `specs/193-admin-form-extensions/` FR-013 (D-300.57, T139) — `extensions`
      // is the slot values of the modules hooked on `customer_account.create`,
      // handed to the Command unchanged.
      const customer = await deps.customerAccountCommandPort.create(
        {
          organizationId: org.id,
          // Handed over as typed: the write port folds it, so this surface
          // cannot disagree with the one the buyer registers through.
          email: body.email,
          password: body.password,
          firstName: body.firstName,
          lastName: body.lastName,
          organizationRoleId: role.id,
          customFieldValues: memberValues,
        },
        body.extensions ? { extensions: body.extensions } : {},
      );
      // Issue #2470 — the Command's one entry, `customer_account.create`, names
      // the fields and the custom-field keys the member was created with
      // (feature 175, FR-021) and commits with the write; the route records no
      // `.admin_create` of its own beside it.
      reply.status(201);
      return { data: await memberDetail(customer, await request.responseLanguage()) };
    },
  );

  app.patch<{ Params: { id: string; customerAccountId: string } }>(
    '/api/v1/admin/organizations/:id/members/:customerAccountId/role',
    {
      preHandler: [requireAdmin('customers:manage'), organizationInReach],
      schema: { body: adminAssignMemberRoleRequestSchema },
    },
    async (request) => {
      const body = adminAssignMemberRoleRequestSchema.parse(request.body);
      const member = await deps.customerAccountRead.findInOrganization(
        request.params.customerAccountId,
        request.params.id,
        { activeOnly: true },
      );
      if (!member) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
      }
      assertVersion(member.updatedAt, body.expectedUpdatedAt);
      // `customer_account.change_role` (`specs/170-organization-roles/` WP-03,
      // FR-062, FR-065): the role of another Organization is `404`, the last
      // administrator's demotion `409`, and its one audit entry — against the
      // Organization, naming the operator — is the record of this change.
      await deps.customerAccountCommandPort.changeRole(member.id, { organizationRoleId: body.roleId });
      const updated = await reloadMember(member.organizationId, member.id);
      return { data: await memberDetail(updated, await request.responseLanguage()) };
    },
  );

  // Feature 056 (T032) — toggle the customer-side roll-up capability. When
  // enabled, this member's login sees/acts across its organization's subtree.
  app.patch<{ Params: { id: string; customerAccountId: string } }>(
    '/api/v1/admin/organizations/:id/members/:customerAccountId/rollup',
    {
      preHandler: [requireAdmin('customers:manage'), organizationInReach],
      schema: { body: adminSetMemberRollupRequestSchema },
    },
    async (request) => {
      const body = adminSetMemberRollupRequestSchema.parse(request.body);
      const member = await deps.customerAccountRead.findInOrganization(
        request.params.customerAccountId,
        request.params.id,
        { activeOnly: true },
      );
      if (!member) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
      }
      assertVersion(member.updatedAt, body.expectedUpdatedAt);
      // `customer_account.set_subtree_rollup` (issue #1338): the owner's
      // Command, whose one audit entry — naming the operator — commits with
      // the write and replaces the hand audit `.admin_rollup_change`.
      const updated = await deps.customerAccountCommandPort.setSubtreeRollup(member.id, {
        enabled: body.subtreeRollupEnabled,
      });
      return { data: await memberDetail(updated, await request.responseLanguage()) };
    },
  );

  app.patch<{ Params: { id: string; customerAccountId: string } }>(
    '/api/v1/admin/organizations/:id/members/:customerAccountId',
    {
      preHandler: [requireAdmin('customers:manage'), organizationInReach],
      schema: { body: adminPatchMemberProfileRequestSchema },
    },
    async (request) => {
      const body = adminPatchMemberProfileRequestSchema.parse(request.body);
      const member = await deps.customerAccountRead.findInOrganization(
        request.params.customerAccountId,
        request.params.id,
        { activeOnly: true },
      );
      if (!member) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
      }
      assertVersion(member.updatedAt, body.expectedUpdatedAt);
      // The uniqueness check, the lower-casing and the "a changed address is
      // no longer verified" rule all went with the write: they are properties
      // of the column, not of this screen.
      // `specs/193-admin-form-extensions/` FR-013 — `extensions` is the slot
      // values of the modules hooked on `customer_account.update_profile`,
      // handed to the Command unchanged.
      const updated = await deps.customerAccountCommandPort.updateProfile(
        member.id,
        {
          ...(body.email !== undefined ? { email: body.email } : {}),
          ...(body.firstName !== undefined ? { firstName: body.firstName } : {}),
          ...(body.lastName !== undefined ? { lastName: body.lastName } : {}),
        },
        body.extensions ? { extensions: body.extensions } : {},
      );
      // Issue #1382 — the Command's one entry, naming the operator and the
      // fields that changed, commits with the write; the route records no
      // `.admin_profile_update` of its own beside it.
      // Issue #3174 — a new address is not verified, so its owner is asked to
      // prove it; the message has no request of theirs to take a channel or a
      // language from.
      if (updated.email !== member.email) {
        await deps.emailVerification
          .request({ customerAccountId: updated.id, salesChannelId: null, language: null })
          .catch((err: unknown) => {
            request.log.error({ err }, '[organizations] the e-mail verification could not be asked for');
          });
      }
      return { data: await memberDetail(updated, await request.responseLanguage()) };
    },
  );

  app.delete<{ Params: { id: string; customerAccountId: string } }>(
    '/api/v1/admin/organizations/:id/members/:customerAccountId',
    { preHandler: [requireAdmin('customers:manage'), organizationInReach] },
    async (request, reply) => {
      const member = await deps.customerAccountRead.findInOrganization(
        request.params.customerAccountId,
        request.params.id,
        { activeOnly: true },
      );
      if (!member) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
      }
      // `customer_account.remove_member`, recorded against the Organization:
      // its one entry commits with the removal, and since issue #1382 the
      // route records no `.admin_remove` of its own beside it.
      await deps.customerAccountCommandPort.removeMember(member.id);
      // The person is told by e-mail. The removal stands whether or not it can be queued, and does
      // not wait for the queue: while Redis is away its client waits too, and does not fail.
      void deps.memberRemoved
        .enqueue({ customerAccountId: member.id, organizationId: member.organizationId })
        .catch((err: unknown) => {
          request.log.error({ err }, '[organizations] the e-mail to a removed member could not be queued');
        });
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/recover-admin-access',
    {
      preHandler: [requireAdmin('customers:manage'), organizationInReach],
      schema: { body: adminRecoverOrgAccessRequestSchema },
    },
    async (request) => {
      const body = adminRecoverOrgAccessRequestSchema.parse(request.body);
      const member = await deps.customerAccountRead.findInOrganization(
        body.promoteCustomerAccountId,
        request.params.id,
        { activeOnly: true },
      );
      if (!member) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
      }
      // The break-glass path an operator reaches *because* the organisation
      // has no administrator left: the administrator-kind role, assigned
      // through `customer_account.change_role` (`contracts/operator-api.md`
      // §3), whose audit entry is the record of the promotion. Promoting to
      // Administrator never trips the last-administrator guard.
      await deps.customerAccountCommandPort.changeRole(member.id, {
        organizationRoleId: await predefinedRoleIdOn(emFactory(), member.organizationId, 'administrator'),
      });
      const updated = await reloadMember(member.organizationId, member.id);
      return { data: await memberDetail(updated, await request.responseLanguage()) };
    },
  );

  // ── Hierarchy (feature 056 US1) ─────────────────────────────────────────
  // Assign/move parent (Command Bus), read subtree/ancestors, and the
  // delete-with-children guard. Mounted only when the tree service + command
  // bus are wired.
  if (deps.treeService && deps.commandBus) {
    const treeService = deps.treeService;
    const commandBus = deps.commandBus;

    // Assign / move / detach parent. `parentId = null` detaches to a root.
    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/parent',
      {
        preHandler: requireAdmin('customers:manage'),
        schema: { body: assignOrganizationParentRequestSchema },
      },
      async (request) => {
        // D-260 — **a write that changes the acting principal's own authority
        // cannot be authorised by that authority.** Parentage is the tenancy
        // graph: feature 056's roll-up expands each assigned node to its
        // subtree (`sales-rep-assignment-service.ts:110-141`), so a scoped
        // admin holding `customers:manage` could hang a foreign organization
        // under one it already holds and widen its own
        // `allowedOrganizationIds` — measured at 200, `[orgA] → [orgA, orgB]`.
        // `Organization` is `@GlobalEntity` and correctly so, so no filter
        // narrowed the read and no classification could. Same idiom, and the
        // same reason, as the credit-inheritance-mode handler below.
        const ctx = getTenantContext();
        if (!ctx || ctx.mode !== 'all') {
          throw new HttpError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Only a platform administrator can change an organization parent.',
          );
        }
        const body = assignOrganizationParentRequestSchema.parse(request.body);
        // A distinct command action for a clean audit label: first-assign /
        // detach ⇒ set_parent; re-parent of an existing child ⇒ move. The
        // choice is shared with `organizationCommandPort.setParent`.
        const command = await makePlaceInTreeCommand(
          emFactory(),
          { tree: treeService },
          { organizationId: request.params.id, parentId: body.parentId },
        );
        // The deferred `per-tree-root` constraint answers at commit, as the
        // pre-check would have (`specs/177-tax-id-scope/` FR-021).
        const updated = await runOrganizationWrite(commandBus, command, () =>
          taxIdSharedAcrossTreesRefusal([]),
        );
        return { data: serializeOrg(updated, await orgScopeTest()) };
      },
    );

    // Read the subtree (descendants incl. self), pre-order.
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/subtree',
      { preHandler: [customersRead, organizationInReach] },
      async (request) => {
        const em = emFactory();
        if (!isUuidShape(request.params.id)) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
        }
        const org = await em.findOne(Organization, { id: request.params.id, deletedAt: null });
        if (!org) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
        }
        const items = await treeService.subtreeNodes(request.params.id, await orgScopeTest());
        return { items };
      },
    );

    // Read the ancestor chain, nearest-first.
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/ancestors',
      { preHandler: [customersRead, organizationInReach] },
      async (request) => {
        const em = emFactory();
        if (!isUuidShape(request.params.id)) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
        }
        const org = await em.findOne(Organization, { id: request.params.id, deletedAt: null });
        if (!org) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
        }
        const items = await treeService.ancestorNodes(request.params.id, await orgScopeTest());
        return { items };
      },
    );

    // Set the per-org credit-inheritance mode (US3). Platform-admin only — a
    // scoped / roll-up actor is rejected 403 (money-behavior switch, R6).
    app.put<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id/credit-inheritance-mode',
      {
        preHandler: requireAdmin('customers:manage'),
        schema: { body: setCreditInheritanceModeRequestSchema },
      },
      async (request) => {
        const ctx = getTenantContext();
        if (!ctx || ctx.mode !== 'all') {
          // Only a platform admin (unrestricted scope) may change credit behavior.
          throw new HttpError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Only a platform administrator can change an organization credit-inheritance mode.',
          );
        }
        const body = setCreditInheritanceModeRequestSchema.parse(request.body);
        const em = emFactory();
        if (!isUuidShape(request.params.id)) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
        }
        const org = await em.findOne(Organization, { id: request.params.id, deletedAt: null });
        if (!org) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
        }
        const updated = await commandBus.run(
          makeSetCreditModeCommand({ organizationId: request.params.id, mode: body.mode }),
        );
        return { data: serializeOrg(updated, await orgScopeTest()) };
      },
    );

    // Delete an organization — blocked (409 has_children) while any child
    // exists (FR-010). Backed by the DB `parent_id ON DELETE RESTRICT`.
    app.delete<{ Params: { id: string } }>(
      '/api/v1/admin/organizations/:id',
      { preHandler: [requireAdmin('customers:manage'), organizationInReach] },
      async (request, reply) => {
        // The soft delete and its one audit entry commit together (issue #1338).
        await commandBus.run(makeDeleteOrganizationCommand({ organizationId: request.params.id }));
        return reply.status(204).send();
      },
    );
  }
}

function serializeAddress(a: AddressRecord): AdminOrganizationAddress {
  return {
    id: a.id,
    organizationId: a.organizationId,
    kind: a.kind,
    recipientName: a.recipientName,
    street: a.street,
    city: a.city,
    postalCode: a.postalCode,
    country: a.country,
    phone: a.phone ?? null,
    isDefault: a.isDefault,
    updatedAt: a.updatedAt.toISOString(),
  };
}

/**
 * The published `adminOrganizationSchema` (issue #599). Of the organizations above this one it
 * names only those `reaches` answers yes for, as the subtree and ancestors answers do.
 */
function serializeOrg(o: Organization, reaches: (organizationId: string) => boolean): AdminOrganization {
  return hideUnreachedParent({
    id: o.id,
    name: o.name,
    legalName: o.legalName ?? null,
    // `null` for a personal organization (`specs/177-tax-id-scope/` O7).
    taxId: o.taxId ?? null,
    status: o.status,
    vatStatus: o.vatStatus,
    isPersonal: o.isPersonal,
    registeredAddress: o.registeredAddress,
    orderConfirmationEmails: o.orderConfirmationEmails ?? [],
    fulfilmentStrategy: o.fulfilmentStrategy ?? null,
    fulfilmentStrategyWarehouseOrder: o.fulfilmentStrategyWarehouseOrder ?? null,
    // Feature 056 — hierarchy.
    parentId: o.parentId ?? null,
    path: reachablePath(o.path, o.id, reaches),
    creditInheritanceMode: o.creditInheritanceMode ?? null,
    version: o.version,
    blockedReason: o.blockedReason ?? null,
    blockedAt: o.blockedAt?.toISOString() ?? null,
    rejectedReason: o.rejectedReason ?? null,
    rejectedAt: o.rejectedAt?.toISOString() ?? null,
    approvedAt: o.approvedAt?.toISOString() ?? null,
    approvedByAdminUserId: o.approvedByAdminUserId ?? null,
    vatValidation: {
      outcome: o.vatValidationOutcome ?? null,
      provider: o.vatValidationProvider ?? null,
      validatedAt: o.vatValidatedAt?.toISOString() ?? null,
      retry: o.taxIdRetrySince
        ? {
            nextAttemptAt: o.taxIdRetryAt?.toISOString() ?? null,
            attempts: o.taxIdRetryAttempts,
            maxAttempts: TAX_ID_RETRY_MAX_ATTEMPTS,
            since: o.taxIdRetrySince.toISOString(),
          }
        : null,
    },
    customFieldValues: o.customFieldValues ?? {},
    // `specs/192-organization-merge/` FR-051, FR-052 — set on an archived loser.
    mergedIntoOrganizationId: o.mergedIntoOrganizationId ?? null,
    mergedAt: o.mergedAt?.toISOString() ?? null,
    mergeId: o.mergeId ?? null,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  }, reaches);
}

function memberFields(m: CustomerAccountRecord): Omit<AdminOrganizationMember, 'organizationRole'> {
  return {
    id: m.id,
    email: m.email,
    firstName: m.firstName,
    lastName: m.lastName,
    subtreeRollupEnabled: m.subtreeRollupEnabled,
    emailVerifiedAt: m.emailVerifiedAt?.toISOString() ?? null,
    twoFactorEnabled: m.twoFactorEnabled,
    lastLoginAt: m.lastLoginAt?.toISOString() ?? null,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

/**
 * A member as an answer shows it (`specs/170-organization-roles/` WP-03; FR-008,
 * FR-073) — the published `adminOrganizationMemberSchema` (issue #599).
 */
function serializeMemberDetail(m: CustomerAccountRecord, organizationRole: OrganizationRoleRef): AdminOrganizationMember {
  return { ...memberFields(m), organizationRole };
}


/**
 * Reads the admin user id from whichever actor decoration is available.
 * Production wiring decorates `request.actor` via the auth plugin; the
 * test harness decorates `request.testActor` via `registerTestAuth`.
 * Falls back to `null` when no admin actor is present (e.g., the auth
 * gate already returned 401, or a future surface invokes this for a
 * system actor).
 */
function resolveAdminUserId(request: FastifyRequest): string | null {
  const testActor = (request as FastifyRequest & { testActor?: { kind: string; adminUserId?: string } }).testActor;
  if (testActor && testActor.kind === 'admin' && testActor.adminUserId) {
    return testActor.adminUserId;
  }
  const actor = (request as FastifyRequest & { actor?: { kind: string; adminUserId?: string } }).actor;
  if (actor && actor.kind === 'admin' && actor.adminUserId) {
    return actor.adminUserId;
  }
  return null;
}

/**
 * Maps the domain errors raised by OrganizationModerationService to their
 * HTTP equivalents. 409 for version mismatch (with `currentVersion` in the
 * body), 404 for missing org, 422 for status-guard violations.
 */
/**
 * Maps OrganizationRestrictionService errors to HTTP. Same 409 contract as
 * the moderation endpoints (the body carries `currentVersion`).
 */
/**
 * Issue #793 — an id that is not a UUID names no Organization: `404`, before
 * PostgreSQL turns it into a 500 (`invalid input syntax for type uuid`).
 */
function assertOrganizationIdShape(id: string): void {
  if (!isUuidShape(id)) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
  }
}

/**
 * Issue #793 — the services read the Organization with `findOneOrFail`, whose
 * `NotFoundError` reached the error handler unmapped and answered 500. An
 * unknown or soft-deleted Organization is the route's `404`, as on every other
 * Organization route; anything else is rethrown as it was.
 */
function rethrowOrganizationNotFound(err: unknown): never {
  if (err instanceof NotFoundError) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
  }
  throw err;
}

void (null as FastifyRequest | null);
