import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  customerCustomFieldValuesRequestSchema,
  ERROR_CODES,
  isCustomFieldValidationFailure,
  organizationPermissionPreHandler,
  supportedLanguageOf,
  type CustomerCustomField,
  type CustomerCustomFieldsResponse,
  type CustomFieldInputSurface,
  type CustomFieldValuePort,
  type OrganizationPermissionGuardRequest,
  type OrganizationPermissionPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { loadLiveOrganization, makeSetCustomFieldValuesCommand } from './commands/set-custom-field-values.command.js';

/**
 * The organization permission that lets a member edit their Organization's
 * custom fields open on {@link ACCOUNT_SURFACE}. Not a member default: the
 * Organization's administrators hold it, and a custom role may be granted it.
 */
export const EDIT_CUSTOM_FIELDS = 'organizations.edit_custom_fields';

/** The input surface of the buyer's company page. */
export const ACCOUNT_SURFACE: CustomFieldInputSurface = 'organization.account';

export interface OrganizationCustomFieldRoutesDeps {
  /** `custom_fields`' value port, resolved per call (a lazy port). */
  customFieldValues: CustomFieldValuePort;
  commandBus: CommandBus;
  emFactory: () => EntityManager;
  organizationPermissions: () => OrganizationPermissionPort;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerContext: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string;
  };
}

/**
 * The buyer's read and edit of their Organization's custom fields — the
 * `organization.account` input surface.
 *
 * - `GET /api/v1/organizations/mine/custom-fields` — every member: the
 *   `customer`-audience fields with their values, never an internal one;
 *   `editable` where the field is open on `organization.account` and the
 *   member holds {@link EDIT_CUSTOM_FIELDS}.
 * - `PATCH /api/v1/organizations/mine/custom-fields` `{ values }` — a member
 *   holding {@link EDIT_CUSTOM_FIELDS}: the patch validated by
 *   `validateAndMergeForCustomerInput` inside the audited
 *   `organization.set_custom_field_values` Command, whose actor is the
 *   customer. Refusals answer `422 CUSTOM_FIELD_VALUE_INVALID`, one entry per
 *   field, in the shape registration answers them.
 */
export async function registerOrganizationCustomFieldRoutes(
  app: FastifyInstance,
  deps: OrganizationCustomFieldRoutesDeps,
): Promise<void> {
  const { requireCustomer, resolveCustomerContext } = deps;
  const editor = [requireCustomer, organizationPermissionPreHandler(deps.organizationPermissions, EDIT_CUSTOM_FIELDS)];

  /** The fields as `request`'s member reads them, from the stored `bag`. */
  async function view(request: FastifyRequest, bag: Record<string, unknown>): Promise<CustomerCustomField[]> {
    const actor = (request as unknown as OrganizationPermissionGuardRequest).actor;
    const { customerAccountId, organizationId } = resolveCustomerContext(request);
    const [described, mayEdit] = await Promise.all([
      deps.customFieldValues.describeForCustomer(
        'organization',
        bag,
        ACCOUNT_SURFACE,
        await request.responseLanguage(),
      ),
      deps.organizationPermissions().can(
        {
          customerAccountId,
          organizationId,
          organizationRoleId: actor.kind === 'customer' ? (actor.organizationRoleId ?? null) : null,
        },
        EDIT_CUSTOM_FIELDS,
      ),
    ]);
    return described.map(({ open, ...field }) => ({ ...field, editable: open && mayEdit }));
  }

  app.get(
    '/api/v1/organizations/mine/custom-fields',
    { preHandler: requireCustomer },
    async (request): Promise<CustomerCustomFieldsResponse> => {
      const { organizationId } = resolveCustomerContext(request);
      const organization = await loadLiveOrganization(deps.emFactory(), organizationId);
      return { data: await view(request, organization.customFieldValues ?? {}) };
    },
  );

  app.patch(
    '/api/v1/organizations/mine/custom-fields',
    { preHandler: editor, schema: { body: customerCustomFieldValuesRequestSchema } },
    async (request): Promise<CustomerCustomFieldsResponse> => {
      const { organizationId } = resolveCustomerContext(request);
      const { values } = customerCustomFieldValuesRequestSchema.parse(request.body);
      const language = supportedLanguageOf(await request.responseLanguage());
      const organization = await deps.commandBus.run(
        makeSetCustomFieldValuesCommand({
          organizationId,
          merge: async (current) => {
            try {
              return await deps.customFieldValues.validateAndMergeForCustomerInput(
                'organization',
                current,
                values,
                ACCOUNT_SURFACE,
                language,
              );
            } catch (err) {
              // Structural, as on registration: the error class is `custom_fields`'.
              if (!isCustomFieldValidationFailure(err)) throw err;
              throw new HttpError(
                422,
                ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
                'One or more custom fields are invalid.',
                err.errors.map((e) => ({ field: e.field, code: e.code, message: e.message, path: e.field, issue: e.message })),
              );
            }
          },
        }),
      );
      return { data: await view(request, organization.customFieldValues ?? {}) };
    },
  );
}
