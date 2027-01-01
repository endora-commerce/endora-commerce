// `reply.setCookie` is not on `FastifyReply`: it is a declaration-merging
// augmentation `@fastify/cookie` contributes. Inside `backend/src` that
// augmentation arrived ambiently, through the host's own dependency and its
// `types` graph — so nothing in this module ever named it. A package compiles
// against its own manifest, where an unnamed dependency does not exist, and the
// property simply is not there (TS2339). The import is type-only, so it loads
// the declarations and emits nothing: registering the plugin stays the host's
// job, exactly as before.
import type {} from '@fastify/cookie';
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import {
  blockCustomerRequestSchema,
  startImpersonationRequestSchema,
  assignOrganizationRequestSchema,
  assignCustomerGroupRequestSchema,
  customFieldValuesSchema,
  customFieldFiltersQueryParamSchema,
  ENTITY_EXTENSIONS_INPUT_KEY,
  EntityExtensionsInputSchema,
  ExtensionsQuerySchema,
  RecordHistoryQuerySchema,
  validateCustomerVatRequestSchema,
  ERROR_CODES,
  isCustomFieldFilterUnavailableFailure,
  isCustomFieldValidationFailure,
  SESSION_COOKIE_NAME,
  ADMIN_SESSION_COOKIE_NAME,
  type AddressReadPort,
  type AdminCustomerListResponse,
  type CartQueryPort,
  type CommunicationConsentPort,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomFieldDefinitionReadPort,
  type CustomFieldValuePort,
  type CustomFieldValues,
  type EntityExtensionsInput,
  type EmailMailerPort,
  type TemplateEmailPort,
  type ImpersonationPort,
  type OrderListPort,
  type OrganizationRoleReadPort,
  type PermissionReadPort,
  type RfqCustomerPort,
  type VatValidator,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { EntityManager } from '@mikro-orm/postgresql';
import { currentSalesChannel, rethrowIfModuleDisabled, type SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import { orgConstraintFor } from '@endora-commerce/platform/tenancy';
import { createCustomFieldsReadCheck, readCustomerHistory, type CustomerHistoryDeps } from './services/customer-history.js';
import type { CustomerModerationService } from './services/customer-moderation-service.js';
import type { CustomerAdminQueryService } from './services/customer-admin-query-service.js';
import type { CustomerOrgAssignmentService } from './services/customer-org-assignment-service.js';
import type { CustomerDeletionService } from './services/customer-deletion-service.js';
import type { CustomerPresenceService } from './services/customer-presence-service.js';
import type { ChannelUrlFacts, CustomerPasswordResetPort } from '@endora-commerce/contracts';
import { accountMessageLanguage, storefrontPagePathFor } from '@endora-commerce/contracts';
import { serializeOrganizationAddress } from './serializers.js';
import { sendAdminPasswordResetEmail } from './services/admin-password-reset-email.js';

const ADMIN_SHADOW_COOKIE = 'admin_shadow_session';

/**
 * `customer_accounts`' table: the host the extension reader attaches a
 * customer's slot values from (`specs/193-admin-form-extensions/` FR-015).
 */
const CUSTOMER_EXTENSION_HOST = 'customer_accounts';

/** The body key the customer page's declared form sends its slot values under. */
const SLOT_ENVELOPE_KEY = ENTITY_EXTENSIONS_INPUT_KEY;

/**
 * `PATCH …/customers/:id/custom-fields`' body, split into the custom-field bag
 * and the slot values (`specs/193-admin-form-extensions/` FR-013, FR-016,
 * D-300.56).
 *
 * The body has always been the flat bag, keyed by definition key, and a new
 * customer definition may no longer be keyed `extensions`. Which reading
 * applies is decided by the customer definitions `validateAndMerge` reads, not
 * by the value's type:
 *
 * - a stored definition keyed `extensions` (made before the key was reserved)
 *   keeps the key: its value is that field's, as before. Slot values cannot be
 *   told apart from it, so an object under the key — which no customer field
 *   value can be — is answered `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`;
 * - otherwise the key is the slot envelope whatever its value, parsed as every
 *   adopting host's is; a value the envelope refuses, a non-object included,
 *   answers `422 VALIDATION_FAILED` naming its path.
 *
 * Both refusals come before anything is read or written.
 */
export function splitCustomFieldPatch(
  body: CustomFieldValues,
  options: { readonly extensionsIsAField: boolean },
): {
  readonly patch: CustomFieldValues;
  readonly extensions: EntityExtensionsInput | undefined;
} {
  if (!Object.prototype.hasOwnProperty.call(body, SLOT_ENVELOPE_KEY)) return { patch: body, extensions: undefined };
  const value = body[SLOT_ENVELOPE_KEY];
  if (options.extensionsIsAField) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      throw new HttpError(
        422,
        ERROR_CODES.CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN,
        'A customer field is keyed "extensions", so this page cannot save the fields modules add. ' +
          'Undo your changes under Additional details to save the rest. To use those fields, delete the "extensions" field in Custom fields.',
        { key: SLOT_ENVELOPE_KEY },
      );
    }
    return { patch: body, extensions: undefined };
  }
  const { [SLOT_ENVELOPE_KEY]: envelope, ...patch } = body;
  const parsed = EntityExtensionsInputSchema.safeParse(envelope);
  if (!parsed.success) {
    throw new HttpError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      'The slot values are invalid.',
      parsed.error.issues.map((issue) => ({ path: [SLOT_ENVELOPE_KEY, ...issue.path].join('.'), issue: issue.message })),
    );
  }
  return { patch, extensions: parsed.data };
}

function setSessionCookie(reply: FastifyReply, value: string, expiresAt: Date): void {
  reply.setCookie(SESSION_COOKIE_NAME, value, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    expires: expiresAt,
    signed: false,
  });
}

/**
 * Admin customer-management routes (feature 040). Block/unblock land here in
 * US3; later user stories extend this file (impersonate, detail, group,
 * delete/restore, presence). Every route is gated by `requireAdmin`.
 */
export type RequireAdminGuard = (
  permission?: string,
) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/**
 * Resolves the acting admin's id, whether they are a Platform Administrator,
 * and (for a scoped Salesperson) the Organizations they may act on.
 */
export type ResolveModerationActor = (
  request: FastifyRequest,
) => Promise<{
  adminUserId: string;
  isPlatformAdmin: boolean;
}>;

/** The sales channel a storefront link is composed for. */
export type CustomerLinkChannel = ChannelUrlFacts & { readonly id: string };

export interface CustomersAdminDeps {
  /**
   * Feature 075 — `customer_accounts`' published read and lifecycle write,
   * where this file used to load and patch that module's entity through an
   * `EntityManager` it no longer needs at all.
   */
  accounts: CustomerAccountReadPort;
  /**
   * `specs/186-aggregate-ports/` (issue #1822) — `customer_accounts`' aggregate
   * port, so the custom-field patch here runs the Command a server-side caller
   * of the port runs.
   */
  accountWrites: Pick<CustomerAccountCommandPort, 'setCustomFieldValues'>;
  /**
   * `specs/170-organization-roles/` WP-03 — the impersonated member's role on
   * the impersonation answer (FR-062, spec *Impersonation*).
   */
  organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
  requireAdmin: RequireAdminGuard;
  resolveModerationActor: ResolveModerationActor;
  moderationService: CustomerModerationService;
  queryService: CustomerAdminQueryService;
  orgAssignmentService: CustomerOrgAssignmentService;
  /**
   * `addresses`' read — the customer's Organization book, which is every
   * customer's one book (`specs/173-b2c-address-book-merge/` OD-1).
   */
  organizationAddresses: Pick<AddressReadPort, 'listForOrganization'>;
  cartQueryService: CartQueryPort;
  /**
   * `orders`' published list (feature 075), where this surface used to hold
   * `Pick<OrderListService, 'list'>` — a type operator in front of a
   * cross-module import of the class.
   */
  orderList: OrderListPort;
  rfqService: RfqCustomerPort;
  /** What the change history is read from (issue #3627); every port is resolved per call. */
  history: Omit<CustomerHistoryDeps, 'mayReadCustomFields'> & {
    readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
  };
  /** `customer_accounts`' register of consents to e-mails (issue #2986). */
  communicationConsents: Pick<CommunicationConsentPort, 'history' | 'proofKeeping'>;
  vatValidator: VatValidator;
  /**
   * `admin_users`' published impersonation seam. The "view as this customer"
   * control lives on this screen and the machinery lives in that module by
   * design, so the surface holds the port rather than a second instance of the
   * service (feature 075).
   */
  impersonationService: ImpersonationPort;
  deletionService: CustomerDeletionService;
  presenceService: CustomerPresenceService;
  passwordResetService: CustomerPasswordResetPort;
  mailer: EmailMailerPort;
  /** Issue #1295 — the reset e-mail's template sender; {@link mailer} is its fallback. */
  templateEmail?: TemplateEmailPort;
  /** Where links to a channel's shop start (issue #3206). */
  storefrontAddressFor: (salesChannelId: string | null) => Promise<string>;
  /**
   * Feature 167 (FR-034), issue #3206 — the channel an admin-sent storefront link is composed
   * for: the one `organizations` writes this Organization's e-mails on. Absent: no prefix.
   */
  linkChannel?: (organizationId: string) => Promise<CustomerLinkChannel | null>;
  /**
   * Feature 055 — validates Customer custom-field values. It no longer
   * persists them: `customer_accounts` owns the row, so its lifecycle port
   * runs the Command and this validator is the merge that port is handed.
   */
  customFieldValues?: CustomFieldValuePort;
  /**
   * `specs/193-admin-form-extensions/` FR-015, D-300.1 — the platform's
   * extension-attribute reader, and the unit of work it reads on: the detail
   * read attaches the slot values of the modules `?extensions=` names. Absent,
   * a requested module is answered as one that serves nothing.
   */
  schemaExtensionReads?: SchemaExtensionReads;
  emFactory?: () => EntityManager;
  /**
   * `specs/193-admin-form-extensions/` D-300.56 — `custom_fields`' definitions,
   * the list `validateAndMerge('customer', …)` reads: whether a stored customer
   * field is keyed `extensions` decides what that body key means. Absent, none is.
   */
  customFieldDefinitions?: Pick<CustomFieldDefinitionReadPort, 'listForEntity'>;
}

export async function registerCustomersAdminRoutes(
  app: FastifyInstance,
  deps: CustomersAdminDeps,
): Promise<void> {
  const { requireAdmin, resolveModerationActor, moderationService } = deps;
  const { impersonationService, queryService, accounts, accountWrites } = deps;
  const customFieldValues = deps.customFieldValues;
  const mayReadCustomFields = createCustomFieldsReadCheck(deps.history.permissions);

  /**
   * The guard chain of every `/api/v1/admin/customers/:id…` route: the
   * permission first, so an anonymous caller still gets 401 and a caller
   * without the code still gets 403 whether or not the customer exists, then
   * the shape of the id. An id that is not a UUID names no customer and answers
   * `404 CUSTOMER_NOT_FOUND` before any read — unchecked, it reached PostgreSQL
   * and came back as a 500 (`invalid input syntax for type uuid`).
   */
  const requireCustomerId = async (request: FastifyRequest): Promise<void> => {
    const { id } = request.params as { id: string };
    if (!isUuidShape(id)) {
      throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
    }
  };
  /**
   * The sub-resources (`custom-fields`, `impersonate`, the `addresses` read,
   * `orders`, `quote-requests`, `carts`, `communication-consents`) also check that the customer exists, after the
   * permission and the shape, so an unknown customer answers
   * `404 CUSTOMER_NOT_FOUND` as the customer itself does — not a sub-resource's
   * own code, nor an empty list that reads as "this customer has nothing"
   * (issue #794). Through `customer_accounts`' `@OrgScoped` read: a customer an
   * operator may not see reads as absent. A soft-deleted one exists here; what
   * each sub-resource does with it is its own answer.
   */
  const requireCustomerExists = async (request: FastifyRequest): Promise<void> => {
    const { id } = request.params as { id: string };
    if ((await accounts.findById(id)) === null) {
      throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
    }
  };
  /**
   * `specs/202-product-visibility-rules/` (FR-099, FR-100, P2; research R-25 decision 4, D15) —
   * an administrator whose product visibility is restricted cannot start an
   * impersonation. `admin_users` owns the refusal; it is asked here, after the
   * permission and **before** the customer id's shape and existence, so a
   * refused administrator gets the same answer whether the customer exists, is
   * deleted, unknown or not an id at all. `start` asks again (defence in depth).
   */
  const refuseRestrictedImpersonationStart = async (request: FastifyRequest): Promise<void> => {
    const actor = await resolveModerationActor(request);
    await impersonationService.assertMayStart({ adminUserId: actor.adminUserId });
  };
  const forCustomer = (permission: string) => [requireAdmin(permission), requireCustomerId];
  const forCustomerSubResource = (permission: string) => [
    requireAdmin(permission),
    requireCustomerId,
    requireCustomerExists,
  ];

  // PATCH /api/v1/admin/customers/:id/custom-fields (feature 055).
  //
  // Feature 075 — the row is `customer_accounts`', so the Command that writes
  // it and the audit row it carries are on that side of the port. What stays
  // here is the merge: this surface owns the screen and resolves
  // `custom_fields`' validator, and the merge has to run between the owner's
  // load and its write or a concurrent patch is lost. Hence the callback.
  if (customFieldValues) {
    app.patch<{ Params: { id: string } }>(
      '/api/v1/admin/customers/:id/custom-fields',
      { preHandler: forCustomerSubResource('customers:manage'), schema: { body: customFieldValuesSchema } },
      async (request) => {
        // `specs/193-admin-form-extensions/` FR-013, FR-016 — the slot values
        // of the customer page's declared form ride on this write, handed to
        // `customer.custom_fields.update` unchanged; a key no present hook
        // module claims is refused before anything is written.
        const body = customFieldValuesSchema.parse(request.body);
        const extensionsIsAField =
          Object.prototype.hasOwnProperty.call(body, SLOT_ENVELOPE_KEY) && deps.customFieldDefinitions !== undefined
            ? (await deps.customFieldDefinitions.listForEntity('customer')).some(
                ({ definition }) => definition.key === SLOT_ENVELOPE_KEY,
              )
            : false;
        const { patch, extensions } = splitCustomFieldPatch(body, { extensionsIsAField });
        const id = request.params.id;
        try {
          await accountWrites.setCustomFieldValues(
            id,
            (current) => customFieldValues.validateAndMerge('customer', current, patch),
            extensions ? { extensions } : {},
          );
          const detail = await queryService.getDetail(id);
          if (!detail) throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
          return { data: detail };
        } catch (err) {
          // The tolerance is narrow and one-shot: a rejected custom-field patch
          // is a 422 and nothing else here is. `rethrowIfModuleDisabled` comes
          // first so a switched-off owner keeps failing closed instead of being
          // laundered into a validation error (AGENTS.md composition item 7).
          rethrowIfModuleDisabled(err);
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
      },
    );
  }

  // GET /api/v1/admin/customers/custom-field-filters — the Customer custom
  // fields the list offers as filters (issue #1903,
  // `specs/157-custom-fields-list-filters/`). A static path, so it is never
  // read as a customer id.
  app.get(
    '/api/v1/admin/customers/custom-field-filters',
    { preHandler: requireAdmin('customers:read') },
    async () => ({ data: await queryService.customFieldFilterFields() }),
  );

  // GET /api/v1/admin/customers — list (authority-scoped)
  app.get<{
    Querystring: {
      q?: string;
      status?: 'active' | 'blocked' | 'deleted';
      organizationId?: string;
      customerGroupId?: string;
      customFieldFilters?: string;
      page?: string;
      pageSize?: string;
    };
  }>(
    '/api/v1/admin/customers',
    { preHandler: requireAdmin('customers:read') },
    async (request): Promise<AdminCustomerListResponse> => {
      const actor = await resolveModerationActor(request);
      const q = request.query;
      const page = Math.max(1, Number.parseInt(q.page ?? '1', 10) || 1);
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(q.pageSize ?? '20', 10) || 20));
      // Issue #1903 — the custom-field filters, as JSON. A repeated parameter
      // arrives as an array, which the schema refuses: a ZodError, answered
      // 400 `VALIDATION_FAILED`.
      const customFieldFilters = customFieldFiltersQueryParamSchema.parse(q.customFieldFilters);
      const result = await queryService
        .list(
          {
            ...(q.q !== undefined ? { q: q.q } : {}),
            ...(q.status !== undefined ? { status: q.status } : {}),
            ...(q.organizationId !== undefined ? { organizationId: q.organizationId } : {}),
            ...(q.customerGroupId !== undefined ? { customerGroupId: q.customerGroupId } : {}),
            ...(customFieldFilters !== undefined ? { customFieldFilters } : {}),
            page,
            pageSize,
          },
          { isPlatformAdmin: actor.isPlatformAdmin },
        )
        .catch((error: unknown) => {
          // A custom field the list does not offer is the caller's mistake:
          // 400, naming it. Everything else is rethrown untouched.
          if (isCustomFieldFilterUnavailableFailure(error)) {
            throw new HttpError(400, ERROR_CODES.CUSTOM_FIELD_FILTER_UNAVAILABLE, error.message, {
              key: error.keys[0] ?? '',
              keys: [...error.keys],
            });
          }
          throw error;
        });
      return { data: result.rows, meta: { page, pageSize, total: result.total } };
    },
  );

  // GET /api/v1/admin/customers/:id — detail
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id',
    { preHandler: forCustomer('customers:read'), config: { request: { query: ExtensionsQuerySchema } } },
    async (request, reply) => {
      const { extensions } = ExtensionsQuerySchema.parse(request.query);
      await resolveModerationActor(request);
      const detail = await queryService.getDetail(request.params.id);
      if (!detail) {
        reply.code(404);
        return { error: { code: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' } };
      }
      // `specs/193-admin-form-extensions/` FR-015, D-300.1 — the requested
      // modules' slot values, attached to the customer this route already
      // authorised; one read per module. Without the parameter the detail is
      // byte-identical to what it always was.
      const requested = extensions === undefined ? [] : extensions.split(',');
      if (requested.length === 0) return { data: detail };
      const attributes =
        deps.schemaExtensionReads === undefined || deps.emFactory === undefined
          ? new Map<string, Record<string, unknown>>()
          : await deps.schemaExtensionReads.attach(deps.emFactory(), CUSTOMER_EXTENSION_HOST, [detail], requested);
      return { data: { ...detail, extensions: attributes.get(detail.id) ?? {} } };
    },
  );

  // POST /api/v1/admin/customers/:id/block
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/block',
    { preHandler: forCustomer('customers:manage'), schema: { body: blockCustomerRequestSchema } },
    async (request) => {
      const actor = await resolveModerationActor(request);
      const body = blockCustomerRequestSchema.parse(request.body ?? {});
      const customer = await moderationService.block({
        targetCustomerAccountId: request.params.id,
        actor,
        reason: body.reason ?? null,
      });
      return { data: { id: customer.id, blocked: customer.blockedAt != null } };
    },
  );

  // POST /api/v1/admin/customers/:id/unblock
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/unblock',
    { preHandler: forCustomer('customers:manage') },
    async (request) => {
      const actor = await resolveModerationActor(request);
      const customer = await moderationService.unblock({
        targetCustomerAccountId: request.params.id,
        actor,
      });
      return { data: { id: customer.id, blocked: customer.blockedAt != null } };
    },
  );

  // POST /api/v1/admin/customers/:id/impersonate (US4) — works for org-less
  // customers (organizationId omitted → target resolved by id alone, R10).
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/impersonate',
    {
      preHandler: [
        requireAdmin('customers:impersonate'),
        refuseRestrictedImpersonationStart,
        requireCustomerId,
        requireCustomerExists,
      ],
      schema: { body: startImpersonationRequestSchema },
    },
    async (request, reply) => {
      const actor = await resolveModerationActor(request);
      const body = startImpersonationRequestSchema.parse(request.body ?? {});
      const cookies = (request as { cookies?: Record<string, string | undefined> }).cookies;
      // Admin session lives in the dedicated admin cookie; fall back to the
      // legacy customer-cookie name so older sessions / test stubs still work.
      const adminCookie =
        cookies?.[ADMIN_SESSION_COOKIE_NAME] ?? cookies?.[SESSION_COOKIE_NAME] ?? '';

      const result = await impersonationService.start({
        adminUserId: actor.adminUserId,
        adminSessionCookieValue: adminCookie,
        customerAccountId: request.params.id,
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
        ...(request.ip ? { ip: request.ip } : {}),
        ...(typeof request.headers['user-agent'] === 'string'
          ? { userAgent: request.headers['user-agent'] }
          : {}),
        requestId: request.id,
        // Issue #3912 — the storefront hand-off is issued for, and redeemable
        // only on, the storefront of the channel this request resolved.
        salesChannelId: currentSalesChannel()?.id ?? null,
      });

      setSessionCookie(reply, result.impersonationCookieValue, result.impersonationExpiresAt);
      reply.setCookie(ADMIN_SHADOW_COOKIE, result.adminShadowSessionCookieValue, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env['NODE_ENV'] === 'production',
        expires: result.impersonationExpiresAt,
        signed: false,
      });

      // The role whose permissions the impersonation acts under — exactly the
      // member's (spec *Impersonation*); the member route guards judge it.
      const impersonated = await accounts.findById(result.impersonatedCustomerAccount.id);
      const organizationRole = impersonated
        ? await deps.organizationRoles.roleRef(
            impersonated.organizationId,
            impersonated.organizationRoleId,
            await request.responseLanguage(),
          )
        : null;
      if (!organizationRole) {
        // Required on the answer (`specs/170-organization-roles/` WP-12); the
        // account was just impersonated and its role is held by a foreign key,
        // so this is unreachable — refuse rather than name no role.
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization role not found.');
      }
      return {
        data: {
          impersonationSessionId: result.impersonationSessionId,
          impersonatedCustomerAccount: {
            id: result.impersonatedCustomerAccount.id,
            email: result.impersonatedCustomerAccount.email,
            firstName: result.impersonatedCustomerAccount.firstName,
            lastName: result.impersonatedCustomerAccount.lastName,
            organizationRole,
          },
          // Issue #3912 — the cookies above are the API host's; this link opens
          // the support session on the storefront's own host.
          storefrontHandoff: {
            url: result.storefrontHandoff.url,
            expiresAt: result.storefrontHandoff.expiresAt.toISOString(),
          },
        },
      };
    },
  );

  // ── Organization assignment (US5) ───────────────────────────────────────

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/organization',
    { preHandler: forCustomer('customers:manage'), schema: { body: assignOrganizationRequestSchema } },
    async (request) => {
      const actor = await resolveModerationActor(request);
      const body = assignOrganizationRequestSchema.parse(request.body);
      const customer = await deps.orgAssignmentService.assign(
        request.params.id,
        body.organizationId,
        actor,
      );
      return { data: { id: customer.id, organizationId: customer.organizationId } };
    },
  );

  /**
   * Detach a customer from the company they belong to.
   *
   * The verb is still `DELETE` and the response still carries the customer's
   * organisation, but since D-178 the organisation it carries is the customer's
   * **own** personal one rather than `null`. An account with no organisation
   * cannot transact and cannot be scoped, and the column refuses one.
   */
  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/organization',
    { preHandler: forCustomer('customers:manage') },
    async (request) => {
      const actor = await resolveModerationActor(request);
      const customer = await deps.orgAssignmentService.unassign(request.params.id, actor);
      return { data: { id: customer.id, organizationId: customer.organizationId } };
    },
  );

  // ── Customer group (US6) ────────────────────────────────────────────────

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/customer-group',
    { preHandler: forCustomer('customers:manage'), schema: { body: assignCustomerGroupRequestSchema } },
    async (request) => {
      const actor = await resolveModerationActor(request);
      const body = assignCustomerGroupRequestSchema.parse(request.body);
      const customer = await deps.orgAssignmentService.setCustomerGroup(
        request.params.id,
        body.customerGroupId,
        actor,
      );
      return { data: { id: customer.id, customerGroupId: customer.customerGroupId ?? null } };
    },
  );

  // ── Addresses (US5) ─────────────────────────────────────────────────────
  //
  // `specs/173-b2c-address-book-merge/` (OD-6): the card is read-only. It lists
  // the customer's Organization book — the one book they order from. Release 2
  // removed the personal address book, and with it the `personal` list and the
  // retired `POST`, which now answers the platform's ordinary `404`. Admin
  // editing of Organization addresses is on the Organization's own page.

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/addresses',
    { preHandler: forCustomerSubResource('customers:read') },
    async (request) => {
      await resolveModerationActor(request);
      // `@OrgScoped` through `customer_accounts`' read: an out-of-scope
      // customer reads as absent, which the guard has already answered
      // `404 CUSTOMER_NOT_FOUND` (issue #794); this arm is a customer deleted
      // between the guard and the read.
      const customer = await accounts.findById(request.params.id);
      if (customer === null) {
        throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
      }
      const organization = await deps.organizationAddresses.listForOrganization(customer.organizationId);
      return { data: { organization: organization.map(serializeOrganizationAddress) } };
    },
  );

  // ── NIP / VAT validation (US5) ──────────────────────────────────────────

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/vat-validate',
    { preHandler: requireAdmin('customers:manage'), schema: { body: validateCustomerVatRequestSchema } },
    async (request) => {
      await resolveModerationActor(request);
      const body = validateCustomerVatRequestSchema.parse(request.body);
      const result = await deps.vatValidator.validate({
        taxId: body.taxId,
        ...(body.countryCode !== undefined ? { countryCode: body.countryCode } : {}),
      });
      return {
        data: {
          outcome: result.outcome,
          legalName: result.legalName,
          address: result.address,
        },
      };
    },
  );

  // ── Read-only history panels (US5) ──────────────────────────────────────

  app.get<{ Params: { id: string }; Querystring: { page?: string; pageSize?: string } }>(
    '/api/v1/admin/customers/:id/orders',
    { preHandler: forCustomerSubResource('customers:read') },
    async (request) => {
      await resolveModerationActor(request);
      const page = Math.max(1, Number.parseInt(request.query.page ?? '1', 10) || 1);
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(request.query.pageSize ?? '20', 10) || 20));
      const result = await deps.orderList.list({
        placedByCustomerAccountId: request.params.id,
        page,
        pageSize,
      });
      return { data: result.rows, meta: { page, pageSize, total: result.total } };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/quote-requests',
    { preHandler: forCustomerSubResource('customers:read') },
    async (request) => {
      await resolveModerationActor(request);
      const customer = await accounts.findById(request.params.id);
      if (customer === null) {
        throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
      }
      // The customer's own quote requests only — never their Organization's.
      const data = await deps.rfqService.listForCustomer({
        customerAccountId: request.params.id,
        organizationId: customer.organizationId,
      });
      return { data };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/carts',
    { preHandler: forCustomerSubResource('customers:read') },
    async (request) => {
      await resolveModerationActor(request);
      return { data: await deps.cartQueryService.listForCustomer(request.params.id) };
    },
  );

  // Read-only (issue #2986): only the customer agrees, and withdrawing for them takes a session opened on
  // their behalf. Personal data, so no cache keeps it.
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/communication-consents',
    { preHandler: forCustomerSubResource('customers:read') },
    async (request, reply) => {
      await resolveModerationActor(request);
      const data = await deps.communicationConsents.history(request.params.id, await request.responseLanguage());
      // Issue #3755 — and how their proof is kept once the account is deleted, which the delete dialog names.
      const proofKeeping = await deps.communicationConsents.proofKeeping();
      return reply.header('Cache-Control', 'private, no-store').send({ data, ...(proofKeeping ? { proofKeeping } : {}) });
    },
  );

  // The change history (issue #3627). Under the code and the reach of the customer's page, deliberately
  // not `audit_log:read`: whoever may open the page may read what happened to the account.
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/history',
    { preHandler: forCustomerSubResource('customers:read'), config: { request: { query: RecordHistoryQuerySchema } } },
    async (request, reply) => {
      const query = RecordHistoryQuerySchema.parse(request.query ?? {});
      const { adminUserId } = await resolveModerationActor(request);
      const page = await readCustomerHistory(
        {
          auditLog: deps.history.auditLog,
          adminUsers: deps.history.adminUsers,
          valueChanges: deps.history.valueChanges,
          customerGroups: deps.history.customerGroups,
          mayReadCustomFields: () => mayReadCustomFields(adminUserId),
        },
        request.params.id,
        query,
        { limitedReach: orgConstraintFor().kind !== 'all' },
      );
      return reply.header('Cache-Control', 'private, no-store').send(page);
    },
  );

  // ── Online customers (US7) ──────────────────────────────────────────────

  app.get(
    '/api/v1/admin/customers/online',
    { preHandler: requireAdmin('customers:read') },
    async (request) => {
      await resolveModerationActor(request);
      return { data: await deps.presenceService.listOnline() };
    },
  );

  // ── Password reset (US7) ────────────────────────────────────────────────

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/password-reset',
    { preHandler: forCustomer('customers:manage') },
    async (request, reply) => {
      await resolveModerationActor(request);
      const customer = await accounts.findById(request.params.id, { activeOnly: true });
      if (!customer) {
        reply.code(404);
        return { error: { code: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' } };
      }
      // Issue #2474 — `customer_accounts`' `customer_account.password_reset_requested`
      // Command: it mints the token and writes the one audit entry, naming the
      // operator from the TenantContext, in one transaction. Counted in the
      // customer's reset throttle as a request by address is, so a 429 reaches
      // the operator from here and nothing is minted or sent.
      const { rawToken, recipientEmail } = await deps.passwordResetService.issueResetTokenForAccount(customer.id);
      if (rawToken) {
        // Feature 167 — the storefront's real reset page (`/password-reset/confirm`;
        // `/reset-password` was served by nothing), under the prefix of the
        // e-mail's language. Issue #1295 — the e-mail is the
        // `customer_password_reset_by_admin` template. Both are in the customer's
        // language while the channel offers it, else the channel's default
        // (issue #3346), so the message and the page it opens agree.
        const channel = deps.linkChannel ? await deps.linkChannel(customer.organizationId) : null;
        const language = accountMessageLanguage(channel, customer.preferredLanguage);
        const path = storefrontPagePathFor({
          path: `/password-reset/confirm?token=${encodeURIComponent(rawToken)}`,
          channel,
          requestedLanguage: language,
        });
        const link = `${await deps.storefrontAddressFor(channel?.id ?? null)}${path}`;
        const sent = await sendAdminPasswordResetEmail(
          { templateEmail: deps.templateEmail, mailer: deps.mailer },
          {
            customerId: customer.id,
            to: recipientEmail ?? customer.email,
            // One message per token, named by its digest: the delivery log keeps the id.
            messageId: `admin-pwd-reset.${customer.id}.${createHash('sha256').update(rawToken, 'utf8').digest('hex').slice(0, 16)}`,
            resetUrl: link,
            language,
            salesChannelId: channel?.id ?? null,
          },
        );
        // Only the transport's refusal is named here. `logged` (issue #186) is the
        // console driver saying no mail server is configured: it has already
        // written the message to the log itself, and the delivery record says so.
        if (sent.via === 'mailer' && sent.outcome.status === 'suppressed') {
          // The reset token is minted either way, and the Command's audit entry
          // records the request rather than the delivery — so the message's own
          // fate is named here and kept by D-59's record.
          request.log.warn(
            { customerId: customer.id, reason: sent.outcome.reason },
            '[customers] the password-reset e-mail was not sent',
          );
        }
      }
      return { data: { ok: true } };
    },
  );

  // ── Soft-delete + restore (US7) ─────────────────────────────────────────

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id',
    { preHandler: forCustomer('customers:manage') },
    async (request) => {
      const actor = await resolveModerationActor(request);
      const customer = await deps.deletionService.softDelete(request.params.id, actor);
      return { data: { id: customer.id, deleted: customer.deletedAt != null } };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/customers/:id/restore',
    { preHandler: forCustomer('customers:manage') },
    async (request) => {
      const actor = await resolveModerationActor(request);
      const customer = await deps.deletionService.restore(request.params.id, actor);
      return { data: { id: customer.id, deleted: customer.deletedAt != null } };
    },
  );
}
