import { customerCustomFieldsResponseSchema, type CustomerCustomField } from '@endora-commerce/contracts';
import type { RequestContext } from './client';
import { apiGetAuthedEnvelope, apiMutate } from './mutations';

/**
 * Issue #2067 — the buyer's Organization custom fields, the
 * `organization.account` input surface.
 *
 * `GET /api/v1/organizations/mine/custom-fields` answers every member the
 * fields the store shows customers, with their values and labels in the
 * request's language, each `editable` or not for this member. It **fails
 * closed**: a failed read, a 404 from a platform without the route, or an
 * answer of another shape is "no fields", and the company page renders as it
 * did before.
 *
 * `PATCH` with `{ values }` edits the fields open on the account; a refusal
 * throws `StorefrontApiError` (`422 CUSTOM_FIELD_VALUE_INVALID` with one
 * `details` entry per field, `403 ORGANIZATION_PERMISSION_REQUIRED`).
 */

const PATH = '/api/v1/organizations/mine/custom-fields';

export async function getOrganizationCustomFields(
  sessionCookie: string,
  ctx?: RequestContext,
): Promise<CustomerCustomField[]> {
  try {
    const response = await apiGetAuthedEnvelope<{ data: unknown }>({
      path: PATH,
      sessionCookie,
      ...(ctx ? { ctx } : {}),
    });
    const parsed = customerCustomFieldsResponseSchema.safeParse(response);
    return parsed.success ? parsed.data.data : [];
  } catch {
    return [];
  }
}

export async function updateOrganizationCustomFields(
  sessionCookie: string,
  ctx: RequestContext | undefined,
  values: Record<string, unknown>,
): Promise<CustomerCustomField[]> {
  const result = await apiMutate<CustomerCustomField[]>({
    method: 'PATCH',
    path: PATH,
    body: { values },
    sessionCookie,
    ...(ctx ? { ctx } : {}),
  });
  return result.data ?? [];
}
