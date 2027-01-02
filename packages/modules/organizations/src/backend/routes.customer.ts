import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  SESSION_COOKIE_NAME,
  changePasswordRequestSchema,
  createAddressRequestSchema,
  myAddressListQuerySchema,
  updateAddressRequestSchema,
  ERROR_CODES,
  organizationPermissionPreHandler,
  requestScopeLanguage,
  type AddressServicePort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type CustomerAuthPort,
  type CustomerEmailVerificationPort,
  type CustomerMeOrganization,
  type CustomerMeResponse,
  type OrganizationPermissionGuardRequest,
  type OrganizationPermissionPort,
  type OrganizationRoleReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
import type { EmailVerificationResendLimit } from './services/email-verification-resend-limit.js';
import { Organization } from './entities/organization.entity.js';
import { describeModerationStatus } from './services/moderation-message.js';
import type { OrganizationsTranslate } from './services/organizations-prose.js';
import { memberSessionRole } from './services/member-role-views.js';
import { readCustomerKnownDevice } from './known-device-cookie.js';

/**
 * The organization permission an Organization's shared addresses are written
 * under (`specs/170-organization-roles/` WP-03; FR-014a, owner ruling OR-8,
 * research R-8b). Declared by `addresses`, which owns the entity and the write
 * behind `addressServicePort`; enforced here, at the route seam. Reading the
 * list stays open to every member.
 */
const MANAGE_ADDRESSES = 'addresses.manage';

export interface OrganizationsCustomerDeps {
  customerAuthService: CustomerAuthPort;
  addressService: AddressServicePort;
  /**
   * `customer_accounts`' own read, where `GET /api/v1/me` used to load that
   * module's entity (feature 075, Phase C). With it off the endpoint fails
   * closed — a profile page that cannot identify its caller must refuse, not
   * render an empty one.
   */
  customerAccountRead: CustomerAccountReadPort;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerContext: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string;
    impersonatorAdminUserId?: string | null;
  };
  /**
   * Feature 040 — org-OPTIONAL resolver for GET /me, so standalone (org-less)
   * customers can load their profile (organizationId null) instead of 422.
   */
  resolveCustomerActorOptionalOrg: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string | null;
    impersonatorAdminUserId?: string | null;
  };
  /** Issue #3174 — *Send again*: the request for a verification e-mail, and how often one account and one address may ask. */
  emailVerification: CustomerEmailVerificationPort;
  emailVerificationResendLimit: Pick<EmailVerificationResendLimit, 'admits'>;
  /** Read-only EntityManager factory for the GET /me endpoint. */
  emFactory: () => EntityManager;
  /**
   * `specs/170-organization-roles/` WP-03 — the member's role and effective
   * permissions on `GET /api/v1/me` (FR-056), and the `addresses.manage` gate
   * (FR-014a). The permission port is resolved per request.
   */
  organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
  organizationPermissions: () => OrganizationPermissionPort;
  /**
   * This module's bundle, for `moderationMessage` in the language the response
   * is answered in (issue #95). Absent, English.
   */
  translate?: OrganizationsTranslate;
}

export async function registerOrganizationsCustomerRoutes(
  app: FastifyInstance,
  deps: OrganizationsCustomerDeps,
): Promise<void> {
  const {
    customerAuthService,
    addressService,
    requireCustomer,
    resolveCustomerContext,
  } = deps;
  // `request.actor` is the `auth` module's declaration-merging augmentation,
  // which a package does not see (see `routes.admin.ts`'s `adminActorOf`); the
  // guard reads it structurally.
  const requireManageAddresses = organizationPermissionPreHandler(deps.organizationPermissions, MANAGE_ADDRESSES);
  const manageAddresses = [
    requireCustomer,
    (request: FastifyRequest) => requireManageAddresses(request as unknown as OrganizationPermissionGuardRequest),
  ];

  app.get(
    '/api/v1/me',
    { preHandler: requireCustomer },
    async (request): Promise<CustomerMeResponse> => {
      const ctx = deps.resolveCustomerActorOptionalOrg(request);
      const em = deps.emFactory();
      const customer = await deps.customerAccountRead.findById(ctx.customerAccountId);
      if (!customer) {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Customer session required.');
      }
      // Feature 040 — org-less customers resolve to organization: null.
      const organization = ctx.organizationId
        ? await em.findOne(Organization, { id: ctx.organizationId })
        : null;
      const impersonatorAdminUserId = ctx.impersonatorAdminUserId ?? null;
      const language = await request.responseLanguage();
      return {
        data: {
          customerAccount: {
            ...serializeCustomer(customer),
            ...(await memberSessionRole(deps.organizationRoles, deps.organizationPermissions(), customer, language)),
          },
          organization: organization
            ? serializeOrganization(
                organization,
                await describeModerationStatus(deps.translate, organization.status, language),
              )
            : null,
          impersonation: impersonatorAdminUserId
            ? { impersonatorAdminUserId }
            : null,
        },
      };
    },
  );

  app.post(
    '/api/v1/me/password',
    { preHandler: requireCustomer, schema: { body: changePasswordRequestSchema } },
    async (request, reply) => {
      const body = changePasswordRequestSchema.parse(request.body);
      const ctx = resolveCustomerContext(request);
      // The password is the account holder's to change. A session an
      // administrator opened on the customer's behalf is refused before the
      // current password is looked at, so it spends no attempt either.
      if ((ctx.impersonatorAdminUserId ?? null) !== null) {
        throw new HttpError(
          403,
          ERROR_CODES.IMPERSONATION_NOT_PERMITTED,
          'Only the account holder can change this. It cannot be changed from a session opened on their behalf.',
        );
      }
      const knownDevice = readCustomerKnownDevice(request);
      await customerAuthService.changePassword(
        ctx.customerAccountId,
        body.currentPassword,
        body.newPassword,
        // The session this request was made from is the one the change keeps;
        // a device the account signed in on keeps its own attempt budget.
        {
          sessionCookieValue: (request as { cookies?: Record<string, string | undefined> })
            .cookies?.[SESSION_COOKIE_NAME],
          ...(knownDevice !== undefined ? { knownDevice } : {}),
        },
      );
      return reply.status(204).send();
    },
  );

  /**
   * Issue #3174 — *Send again*: another verification e-mail to the account's
   * own address, on the channel and in the language of the request. One answer
   * in every case — sent, over the limit, already verified, or a queue that
   * could not be reached, which is logged: the page says what to do next, and
   * none of these changes it.
   */
  app.post('/api/v1/me/email-verification/resend', { preHandler: requireCustomer }, async (request, reply) => {
    const ctx = deps.resolveCustomerActorOptionalOrg(request);
    if ((ctx.impersonatorAdminUserId ?? null) !== null) {
      throw new HttpError(
        403,
        ERROR_CODES.IMPERSONATION_NOT_PERMITTED,
        'Only the account holder can ask for this. It cannot be asked for from a session opened on their behalf.',
      );
    }
    const channel = currentSalesChannel();
    const language = channel ? requestScopeLanguage(channel, request.headers['accept-language']) : null;
    try {
      const customer = await deps.customerAccountRead.findById(ctx.customerAccountId);
      if (customer && !customer.emailVerifiedAt && (await deps.emailVerificationResendLimit.admits(customer))) {
        await deps.emailVerification.request({
          customerAccountId: customer.id,
          salesChannelId: channel?.id ?? null,
          language,
        });
      }
    } catch (err) {
      request.log.error({ err }, '[organizations] the e-mail verification could not be asked for');
    }
    return reply.status(202).send();
  });

  app.get(
    '/api/v1/organizations/mine/addresses',
    { preHandler: requireCustomer, config: { request: { query: myAddressListQuerySchema } } },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      const { kind } = myAddressListQuerySchema.parse(request.query ?? {});
      const list = await addressService.list(ctx.organizationId);
      // A repeated `kind` is any of them, and one no address has finds none.
      const asked = kind === undefined ? list : list.filter((address) => [kind].flat().includes(address.kind));
      return { data: asked.map(serializeAddress) };
    },
  );

  app.post(
    '/api/v1/organizations/mine/addresses',
    { preHandler: manageAddresses, schema: { body: createAddressRequestSchema } },
    async (request, reply) => {
      const ctx = resolveCustomerContext(request);
      const body = createAddressRequestSchema.parse(request.body);
      const address = await addressService.createAddress(ctx.organizationId, {
        kind: body.kind,
        recipientName: body.recipientName,
        street: body.street,
        city: body.city,
        postalCode: body.postalCode,
        country: body.country,
        ...(body.phone !== undefined ? { phone: body.phone } : {}),
        ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
      });
      reply.status(201);
      return { data: serializeAddress(address) };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/organizations/mine/addresses/:id',
    { preHandler: manageAddresses, schema: { body: updateAddressRequestSchema } },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      const body = updateAddressRequestSchema.parse(request.body);
      const address = await addressService.updateAddress(ctx.organizationId, request.params.id, {
        ...(body.recipientName !== undefined ? { recipientName: body.recipientName } : {}),
        ...(body.street !== undefined ? { street: body.street } : {}),
        ...(body.city !== undefined ? { city: body.city } : {}),
        ...(body.postalCode !== undefined ? { postalCode: body.postalCode } : {}),
        ...(body.country !== undefined ? { country: body.country } : {}),
        ...(body.phone !== undefined ? { phone: body.phone } : {}),
        ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
      });
      return { data: serializeAddress(address) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/organizations/mine/addresses/:id',
    { preHandler: manageAddresses },
    async (request, reply) => {
      const ctx = resolveCustomerContext(request);
      await addressService.deleteAddress(ctx.organizationId, request.params.id);
      return reply.status(204).send();
    },
  );
}

function serializeAddress(a: {
  id: string;
  organizationId: string;
  kind: 'delivery' | 'billing';
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone?: string | null;
  isDefault: boolean;
}) {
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
  };
}

/** `GET /api/v1/me`'s account without the session's role fields, which the handler adds (issue #599). */
function serializeCustomer(
  c: CustomerAccountRecord,
): Omit<CustomerMeResponse['data']['customerAccount'], 'organizationRole' | 'permissions'> {
  return {
    id: c.id,
    organizationId: c.organizationId,
    email: c.email,
    firstName: c.firstName,
    lastName: c.lastName,
    emailVerifiedAt: c.emailVerifiedAt?.toISOString() ?? null,
    twoFactorEnabled: c.twoFactorEnabled,
    // Issue #652 (D-292) — the buyer's e-mail language, for the account page.
    preferredLanguage: c.preferredLanguage,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

function serializeOrganization(o: Organization, moderationMessage: string | null): CustomerMeOrganization {
  return {
    id: o.id,
    name: o.name,
    legalName: o.legalName ?? null,
    // `null` for a personal organization (`specs/177-tax-id-scope/` O8).
    taxId: o.taxId ?? null,
    status: o.status,
    vatStatus: o.vatStatus,
    isPersonal: o.isPersonal,
    registeredAddress: o.registeredAddress,
    version: o.version,
    canTransact: o.status === 'active',
    /**
     * Localized, customer-safe explanation of the current Organization status
     * when ordering is unavailable, `null` for `active`. The storefront uses it
     * as the disabled-CTA tooltip / cart-banner body.
     */
    moderationMessage,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  };
}
