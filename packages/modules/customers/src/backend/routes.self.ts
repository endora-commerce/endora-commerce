import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type {
  CustomerAccountPreferencePort,
  CustomerAccountReadPort,
  CustomerAuthPort,
  OrderListPort,
  OrganizationPermissionPort,
  OrganizationRoleReadPort,
  RfqCustomerPort,
} from '@endora-commerce/contracts';
import {
  SESSION_COOKIE_NAME,
  changePasswordRequestSchema,
  patchCustomerPreferredLanguageBodySchema,
  toScopeChannel,
  updateCustomerDefaultsRequestSchema,
  ERROR_CODES,
  type PatchCustomerPreferredLanguageResponse,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import type { CustomerDefaultsService } from './services/customer-defaults-service.js';
import { addressBookRetired } from './address-book-retired.js';

/**
 * Customer self-service routes (feature 040, US1). Each endpoint is scoped to
 * the authenticated customer's own data (FR-011); org-only capabilities are
 * simply absent for org-less customers (FR-003).
 */
export type RequireCustomerGuard = (
  req: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>;

export interface CustomerActorView {
  customerAccountId: string;
  organizationId: string | null;
  /**
   * The administrator who opened this session on the customer's behalf, or
   * `null` / absent for the customer's own session.
   */
  impersonatorAdminUserId?: string | null;
}

/**
 * Resolves the authenticated customer WITHOUT requiring an Organization —
 * org-less customers are first-class here (FR-003). Injected by the host so
 * the actor source (production `request.actor` vs test `request.testActor`)
 * stays out of the route logic.
 */
export type ResolveCustomerActor = (
  request: FastifyRequest,
) => CustomerActorView;

export interface CustomersSelfDeps {
  /**
   * Feature 075 — `customer_accounts`' published read. The own-profile
   * endpoint used to load that module's entity through an `EntityManager` this
   * route file no longer needs at all.
   */
  accounts: CustomerAccountReadPort;
  /**
   * `specs/170-organization-roles/` WP-03 — the profile names the member's
   * role and effective permissions (FR-008, FR-056), not the legacy enum.
   */
  organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
  organizationPermissions: Pick<OrganizationPermissionPort, 'effective'>;
  requireCustomer: RequireCustomerGuard;
  resolveCustomerActor: ResolveCustomerActor;
  customerAuthService: CustomerAuthPort;
  /**
   * `orders`' published list (feature 075). It used to be a lazy getter over
   * `Pick<OrderListService, 'list'>` — a type operator in front of a
   * cross-module import of the class. The port keeps the getter's timing: the
   * service is built inside the `orders` plugin body, so a call made before
   * route registration answers 503 rather than a `null` this file would have
   * to remember to check.
   */
  orderList: OrderListPort;
  rfqService: RfqCustomerPort;
  customerDefaultsService: CustomerDefaultsService;
  /**
   * Issue #652 (D-292) — `customer_accounts`' preference write, for the buyer's
   * explicit choice of their e-mail language.
   */
  preferences: CustomerAccountPreferencePort;
}

export async function registerCustomersSelfRoutes(
  app: FastifyInstance,
  deps: CustomersSelfDeps,
): Promise<void> {
  const { accounts, requireCustomer, customerAuthService, resolveCustomerActor } = deps;
  const { orderList, rfqService } = deps;
  const { customerDefaultsService } = deps;

  /**
   * The caller's Organization. Always on the actor since D-178; the account
   * read is the type guard's other arm, not a supported org-less mode.
   */
  const organizationOf = async (actor: CustomerActorView): Promise<string> => {
    if (actor.organizationId !== null) return actor.organizationId;
    const customer = await accounts.findById(actor.customerAccountId);
    if (!customer) {
      throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
    }
    return customer.organizationId;
  };

  // GET /api/v1/me/customer — own profile
  app.get(
    '/api/v1/me/customer',
    { preHandler: requireCustomer },
    async (request) => {
      const actor = resolveCustomerActor(request);
      const customer = await accounts.findById(actor.customerAccountId);
      if (!customer) {
        throw new HttpError(
          404,
          ERROR_CODES.CUSTOMER_NOT_FOUND,
          'Customer not found.',
        );
      }
      const [organizationRole, effective] = await Promise.all([
        deps.organizationRoles.roleRef(
          customer.organizationId,
          customer.organizationRoleId,
          await request.responseLanguage(),
        ),
        deps.organizationPermissions.effective({
          customerAccountId: customer.id,
          organizationId: customer.organizationId,
          organizationRoleId: customer.organizationRoleId,
        }),
      ]);
      if (!organizationRole) {
        // Every account holds a role of its own Organization (a composite
        // foreign key): a role the port cannot find is a broken invariant.
        throw new HttpError(500, ERROR_CODES.INTERNAL, "The customer's organization role could not be found.");
      }
      return {
        data: {
          id: customer.id,
          email: customer.email,
          firstName: customer.firstName,
          lastName: customer.lastName,
          organizationId: customer.organizationId ?? null,
          customerGroupId: customer.customerGroupId ?? null,
          twoFactorEnabled: customer.twoFactorEnabled,
          preferredLanguage: customer.preferredLanguage,
          organizationRole,
          permissions: [...effective.permissions],
        },
      };
    },
  );

  // PATCH /api/v1/me/customer/preferred-language — issue #652 (D-292).
  //
  // The buyer's explicit choice of the language their e-mails are written in,
  // and the only write that overwrites a stored value. The language must be one
  // the request's sales channel offers — matched case-insensitively, stored as
  // the channel spells it — so a sender resolving it against that channel
  // finds it exactly. The actor's own row only; the id is never read from the
  // request.
  app.patch(
    '/api/v1/me/customer/preferred-language',
    { preHandler: requireCustomer, schema: { body: patchCustomerPreferredLanguageBodySchema } },
    async (request): Promise<PatchCustomerPreferredLanguageResponse> => {
      const actor = resolveCustomerActor(request);
      const body = patchCustomerPreferredLanguageBodySchema.parse(request.body);
      const requested = body.preferredLanguage.toLowerCase();
      const offered = toScopeChannel(getResolvedChannel()).languages.find(
        (language) => language.toLowerCase() === requested,
      );
      if (offered === undefined) {
        throw new HttpError(
          422,
          ERROR_CODES.PREFERRED_LANGUAGE_NOT_OFFERED,
          'This store does not offer that language.',
        );
      }
      const account = await deps.preferences.setPreferredLanguage(actor.customerAccountId, offered);
      return { data: { preferredLanguage: account.preferredLanguage ?? offered } };
    },
  );

  // POST /api/v1/me/customer/change-password
  app.post(
    '/api/v1/me/customer/change-password',
    { preHandler: requireCustomer, schema: { body: changePasswordRequestSchema } },
    async (request, reply) => {
      const actor = resolveCustomerActor(request);
      const body = changePasswordRequestSchema.parse(request.body);
      // The password is the account holder's to change, as on
      // `POST /api/v1/me/password`. A session an administrator opened on the
      // customer's behalf is refused before the current password is looked
      // at, so it spends no attempt either.
      if ((actor.impersonatorAdminUserId ?? null) !== null) {
        throw new HttpError(
          403,
          ERROR_CODES.IMPERSONATION_NOT_PERMITTED,
          'Only the account holder can change this. It cannot be changed from a session opened on their behalf.',
        );
      }
      await customerAuthService.changePassword(
        actor.customerAccountId,
        body.currentPassword,
        body.newPassword,
        // The session this request was made from is the one the change keeps.
        {
          sessionCookieValue: (request as { cookies?: Record<string, string | undefined> })
            .cookies?.[SESSION_COOKIE_NAME],
        },
      );
      reply.code(204);
      return null;
    },
  );

  // GET /api/v1/me/customer/orders — own orders, aggregated across channels
  app.get<{ Querystring: { page?: string; pageSize?: string } }>(
    '/api/v1/me/customer/orders',
    { preHandler: requireCustomer },
    async (request) => {
      const actor = resolveCustomerActor(request);
      const page = Math.max(1, Number.parseInt(request.query.page ?? '1', 10) || 1);
      const pageSize = Math.min(
        100,
        Math.max(1, Number.parseInt(request.query.pageSize ?? '20', 10) || 20),
      );
      const result = await orderList.list({
        placedByCustomerAccountId: actor.customerAccountId,
        page,
        pageSize,
      });
      return {
        data: result.rows,
        meta: { page, pageSize, total: result.total },
      };
    },
  );

  // GET /api/v1/me/customer/quote-requests — own RFQs
  app.get(
    '/api/v1/me/customer/quote-requests',
    { preHandler: requireCustomer },
    async (request) => {
      const actor = resolveCustomerActor(request);
      // Unreachable since D-178: every signed-in customer carries an
      // Organization (`customer_accounts.organization_id` is `NOT NULL`), so
      // this is a type guard over an optional actor field and not a supported
      // "org-less customer" mode.
      if (actor.organizationId === null) {
        return { data: [] };
      }
      // The customer's own quote requests only — never the Organization's.
      const data = await rfqService.listForCustomer({
        customerAccountId: actor.customerAccountId,
        organizationId: actor.organizationId,
      });
      return { data };
    },
  );

  // ── Address book (US2) — retired ──────────────────────────────────────
  //
  // `specs/173-b2c-address-book-merge/` release 1 (OD-3, OD-5, OD-8): the
  // personal address book is retired for everyone. Every former endpoint
  // answers `410 CUSTOMER_ADDRESS_BOOK_RETIRED` — reads included, since the
  // book they served no longer exists for its customer — and the one book is
  // the Organization's, at `/api/v1/organizations/mine/addresses`. The
  // customer guard still runs first, so an anonymous caller is told to sign in
  // rather than about a book. Release 2 removes these routes.
  for (const [method, url] of [
    ['GET', '/api/v1/me/customer/addresses'],
    ['POST', '/api/v1/me/customer/addresses'],
    ['PATCH', '/api/v1/me/customer/addresses/:addressId'],
    ['DELETE', '/api/v1/me/customer/addresses/:addressId'],
    ['PUT', '/api/v1/me/customer/addresses/:addressId/default'],
  ] as const) {
    app.route({ method, url, preHandler: requireCustomer, handler: async () => addressBookRetired() });
  }

  // ── Default payment / delivery method; address defaults read (US2) ──────

  // GET /api/v1/me/customer/defaults
  app.get(
    '/api/v1/me/customer/defaults',
    { preHandler: requireCustomer },
    async (request) => {
      const actor = resolveCustomerActor(request);
      return {
        data: await customerDefaultsService.getForCustomer(actor.customerAccountId, await organizationOf(actor)),
      };
    },
  );

  // PUT /api/v1/me/customer/defaults
  app.put(
    '/api/v1/me/customer/defaults',
    { preHandler: requireCustomer, schema: { body: updateCustomerDefaultsRequestSchema } },
    async (request) => {
      const actor = resolveCustomerActor(request);
      const body = updateCustomerDefaultsRequestSchema.parse(request.body);
      // FR-010 — an address default lives in the Organization book now, where
      // it is set; naming one here, even as `null`, is a personal-book write.
      if (body.billingAddressId !== undefined || body.shippingAddressId !== undefined) {
        addressBookRetired();
      }
      const updated = await customerDefaultsService.setForCustomer(
        actor.customerAccountId,
        await organizationOf(actor),
        {
          paymentMethodId: body.paymentMethodId,
          deliveryMethodId: body.deliveryMethodId,
        },
        {
          customerAccountId: actor.customerAccountId,
          ...(typeof request.headers['user-agent'] === 'string'
            ? { userAgent: request.headers['user-agent'] }
            : {}),
          ipAddress: request.ip,
        },
      );
      return { data: updated };
    },
  );
}
