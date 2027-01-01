import { expect } from '@playwright/test';

/**
 * What the write-capable conformance project does as an operator and as a buyer
 * (`specs/213-url-redirects/` T152; ruling 1 on #2750).
 *
 * The read-only project (`test/conformance/`) changes no setting. This one does —
 * it saves and deletes rules through the admin API, switches a module, closes a
 * channel to anonymous visitors, creates products and signs a buyer in — so every
 * change is recorded in a {@link Restorations} the moment it is made, and the spec
 * runs them back in `afterAll`, whatever the tests did.
 *
 * The sign-in details default to the demo seed's (`endora demo seed`, which
 * `scripts/lib/storefront-stack.sh` runs) and may be named for another stack.
 */

export const STOREFRONT_URL = process.env['STOREFRONT_URL'] ?? 'http://127.0.0.1:3000';
export const BACKEND_URL = process.env['PUBLIC_API_BASE_URL'] ?? 'http://127.0.0.1:3001';

const ADMIN_EMAIL = process.env['CONFORMANCE_ADMIN_EMAIL'] ?? 'admin@demo.local';
const ADMIN_PASSWORD = process.env['CONFORMANCE_ADMIN_PASSWORD'] ?? 'ChangeMe!123';
const BUYER_EMAIL = process.env['CONFORMANCE_BUYER_EMAIL'] ?? 'buyer@demo-org.example';
const BUYER_PASSWORD = process.env['CONFORMANCE_BUYER_PASSWORD'] ?? 'ChangeMe!123';

/** SC-002: a change made by an operator is in force on a running storefront within this. */
export const IN_FORCE_WITHIN_MS = 60_000;

/** One `name=value` pair out of a response's `Set-Cookie` headers. */
function cookieFrom(response: Response, name: string): string {
  const pair = response.headers
    .getSetCookie()
    .map((header) => header.split(';')[0] ?? '')
    .find((value) => value.startsWith(`${name}=`));
  if (pair === undefined) throw new Error(`the sign-in answered ${response.status} without a ${name} cookie`);
  return pair;
}

async function signIn(path: string, email: string, password: string, cookie: string): Promise<{ cookie: string; body: unknown }> {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body: unknown = await response.json().catch(() => null);
  expect(response.status, `${path} as ${email}: ${JSON.stringify(body)}`).toBe(200);
  return { cookie: cookieFrom(response, cookie), body };
}

/** The admin API, signed in as an operator. */
export interface AdminApi {
  call<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }>;
  /** As {@link call}, and the status must be `expected`. */
  ok<T = unknown>(method: string, path: string, body: unknown, expected: number): Promise<T>;
}

export async function signInAdmin(): Promise<AdminApi> {
  const { cookie } = await signIn('/api/v1/auth/admin/login', ADMIN_EMAIL, ADMIN_PASSWORD, 'b2b_admin_session');
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const response = await fetch(`${BACKEND_URL}${path}`, {
      method,
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text === '' ? null : JSON.parse(text)) as T };
  };
  return {
    call,
    async ok<T>(method: string, path: string, body: unknown, expected: number) {
      const answer = await call<T>(method, path, body);
      expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body)}`).toBe(expected);
      return answer.body;
    },
  };
}

/** A signed-in buyer: the session cookie the storefront stores verbatim, and its Organization. */
export interface Buyer {
  readonly cookie: string;
  readonly organizationId: string;
}

export async function signInBuyer(): Promise<Buyer> {
  const { cookie, body } = await signIn('/api/v1/auth/customer/login', BUYER_EMAIL, BUYER_PASSWORD, 'b2b_session');
  const organizationId = (body as { data?: { customerAccount?: { organizationId?: string } } }).data?.customerAccount
    ?.organizationId;
  if (organizationId === undefined) throw new Error(`the buyer sign-in named no Organization: ${JSON.stringify(body)}`);
  return { cookie, organizationId };
}

/** A storefront answer, never followed. */
export interface Served {
  readonly status: number;
  /** The `Location` header's path and query, origin dropped; `null` without one. */
  readonly location: string | null;
}

export async function served(path: string, buyer?: Buyer): Promise<Served> {
  const response = await fetch(`${STOREFRONT_URL}${path}`, {
    redirect: 'manual',
    headers: buyer === undefined ? {} : { cookie: buyer.cookie },
  });
  await response.body?.cancel();
  const location = response.headers.get('location');
  if (location === null) return { status: response.status, location: null };
  const url = new URL(location, STOREFRONT_URL);
  return { status: response.status, location: `${url.pathname}${url.search}` };
}

/**
 * Ask `probe` once a second until `accept` holds, and answer how long that took. Fails, with the
 * last answer, when it does not hold within `withinMs`.
 */
export async function until<T>(
  label: string,
  probe: () => Promise<T>,
  accept: (value: T) => boolean,
  withinMs = IN_FORCE_WITHIN_MS,
): Promise<{ value: T; elapsedMs: number }> {
  const started = Date.now();
  let last: T | undefined;
  for (;;) {
    last = await probe();
    const elapsedMs = Date.now() - started;
    if (accept(last)) return { value: last, elapsedMs };
    if (elapsedMs > withinMs) {
      throw new Error(`${label}: not within ${withinMs / 1000} s; the last answer was ${JSON.stringify(last)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/**
 * Everything a spec changed, put back in reverse order. Each step runs whatever the
 * others do, and the failures are reported together, so one step that cannot be
 * undone never leaves the rest in place.
 */
export class Restorations {
  private readonly steps: { label: string; undo: () => Promise<void> }[] = [];

  /** Record a change; the answer undoes it now (and only once). */
  add(label: string, undo: () => Promise<void>): () => Promise<void> {
    const step = { label, undo };
    this.steps.push(step);
    return async () => {
      const at = this.steps.indexOf(step);
      if (at === -1) return;
      this.steps.splice(at, 1);
      await undo();
    };
  }

  async runAll(): Promise<void> {
    const failures: string[] = [];
    while (this.steps.length > 0) {
      const step = this.steps.pop()!;
      try {
        await step.undo();
      } catch (error) {
        failures.push(`${step.label}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length > 0) throw new Error(`could not put back what this run changed:\n  ${failures.join('\n  ')}`);
  }
}

/** The channel the storefront serves without an `X-Sales-Channel`, as the admin API knows it. */
export interface Channel {
  readonly id: string;
  readonly code: string;
  readonly anonymousAccess: boolean;
  /** `p` under the default language's prefix (`/pl/x`), or `p` when it has none. */
  at(path: string): string;
}

export async function defaultChannel(admin: AdminApi): Promise<Channel> {
  const response = await fetch(`${BACKEND_URL}/api/v1/storefront/sales-channel`);
  expect(response.status, 'the storefront channel read').toBe(200);
  const { data } = (await response.json()) as {
    data: { code: string; urlLanguages: { prefix: string; prefixed: boolean; isDefault: boolean }[] };
  };
  const main = data.urlLanguages.find((language) => language.isDefault);
  const detail = await admin.ok<{ id: string; anonymousAccess: boolean }>(
    'GET',
    `/api/v1/admin/sales-channels/${encodeURIComponent(data.code)}`,
    undefined,
    200,
  );
  return {
    id: detail.id,
    code: data.code,
    anonymousAccess: detail.anonymousAccess,
    at: (path) => (main?.prefixed === true ? `/${main.prefix}${path}` : path),
  };
}

/** Open or close `code` to anonymous visitors through the admin API; answers the change's `updatedAt`. */
export async function setAnonymousAccess(admin: AdminApi, code: string, anonymousAccess: boolean): Promise<string> {
  const path = `/api/v1/admin/sales-channels/${encodeURIComponent(code)}`;
  const { version } = await admin.ok<{ version: number }>('GET', path, undefined, 200);
  const { updatedAt } = await admin.ok<{ updatedAt: string }>('PATCH', path, { anonymousAccess, expectedVersion: version }, 200);
  return updatedAt;
}

/** When the channel's map was last compiled, by the backend's clock; `null` before the first compile. */
export async function compiledAt(admin: AdminApi, channelId: string): Promise<string | null> {
  const { data } = await admin.ok<{ data: { salesChannelId: string; compiledAt: string | null }[] }>(
    'GET',
    '/api/v1/admin/url-redirects/channels',
    undefined,
    200,
  );
  return data.find((state) => state.salesChannelId === channelId)?.compiledAt ?? null;
}

const RULES = '/api/v1/admin/url-redirects/rules';

/** Save a rule through the admin API; its deletion is recorded in `restorations`. */
export async function saveRule(
  admin: AdminApi,
  restorations: Restorations,
  rule: Record<string, unknown>,
): Promise<{ id: string; remove: () => Promise<void> }> {
  const { data } = await admin.ok<{ data: { id: string } }>(
    'POST',
    RULES,
    { languageCode: null, matchType: 'exact', ...rule },
    201,
  );
  const remove = restorations.add(`delete rule ${String(rule['source'])}`, async () => {
    const { status, body } = await admin.call('DELETE', `${RULES}/${data.id}`);
    if (status !== 204 && status !== 404) throw new Error(`DELETE rule answered ${status}: ${JSON.stringify(body)}`);
  });
  return { id: data.id, remove };
}

/** A rule's `health`, which says whether the channel's map was compiled with it. */
export async function ruleHealth(admin: AdminApi, id: string): Promise<string> {
  const { data } = await admin.ok<{ data: { health: string } }>('GET', `${RULES}/${id}`, undefined, 200);
  return data.health;
}

/** Create an active product through the admin API; its deletion is recorded in `restorations`. */
export async function createProduct(
  admin: AdminApi,
  restorations: Restorations,
  product: { sku: string; name: string; allowedOrganizationIds?: string[] },
): Promise<{ id: string; slug: string }> {
  const { data } = await admin.ok<{ data: { id: string; slug: string } }>(
    'POST',
    '/api/v1/admin/catalog/products',
    {
      sku: product.sku,
      type: 'simple',
      name: product.name,
      description: null,
      categoryIds: [],
      attributeValues: {},
      status: 'active',
      ...(product.allowedOrganizationIds === undefined
        ? { visibility: 'public' }
        : { visibility: 'organization_restricted', allowedOrganizationIds: product.allowedOrganizationIds }),
    },
    201,
  );
  restorations.add(`delete product ${product.sku}`, async () => {
    const { status, body } = await admin.call('DELETE', `/api/v1/admin/catalog/products/${data.id}`);
    if (status !== 204 && status !== 404) throw new Error(`DELETE product answered ${status}: ${JSON.stringify(body)}`);
  });
  return data;
}

const REVIEWS = '/api/v1/admin/product-reviews';

/** Switch a module on through its activation control; `restorations` switches one that was off back off. */
export async function switchModuleOn(admin: AdminApi, restorations: Restorations, moduleId: string): Promise<void> {
  const setting = await admin.ok<{ defaultValue: unknown; globalValue: unknown }>('GET', `/api/v1/admin/settings/${moduleId}.enabled`, undefined, 200);
  if ((setting.globalValue ?? setting.defaultValue) === true) return;
  const activation = `/api/v1/admin/modules/${moduleId}/activation`;
  restorations.add(`switch ${moduleId} back off`, async () => {
    await admin.ok('POST', activation, { active: false }, 200);
  });
  await admin.ok('POST', activation, { active: true }, 200);
}

/** A signed-in buyer's review of a product; its deletion is recorded in `restorations`. */
export async function submitReview(
  admin: AdminApi,
  restorations: Restorations,
  buyer: Buyer,
  review: { productId: string; rating: number; title: string; body: string; displayName: string },
): Promise<string> {
  const response = await fetch(`${BACKEND_URL}/api/v1/product-reviews`, {
    method: 'POST',
    headers: { cookie: buyer.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(review),
  });
  const body = (await response.json()) as { data?: { id: string } };
  expect(response.status, `the review: ${JSON.stringify(body)}`).toBe(201);
  const id = body.data!.id;
  restorations.add(`delete review ${id}`, async () => {
    const answer = await admin.call('DELETE', `${REVIEWS}/${id}`);
    if (answer.status !== 204 && answer.status !== 404) throw new Error(`DELETE review answered ${answer.status}: ${JSON.stringify(answer.body)}`);
  });
  return id;
}

/** Publish a waiting review as the operator does, at the version read. */
export async function approveReview(admin: AdminApi, id: string): Promise<void> {
  const { data } = await admin.ok<{ data: { version: number } }>('GET', `${REVIEWS}/${id}`, undefined, 200);
  await admin.ok('POST', `${REVIEWS}/${id}/approve`, { expectedVersion: data.version }, 200);
}

/** The whole page, as a crawler receives it; `null` for any answer but 200. */
export async function servedHtml(path: string): Promise<string | null> {
  const response = await fetch(`${STOREFRONT_URL}${path}`, { redirect: 'manual' });
  const html = await response.text();
  return response.status === 200 ? html : null;
}

const ENABLED_SETTING = '/api/v1/admin/settings/url_redirects.enabled';
const ACTIVATION = '/api/v1/admin/modules/url_redirects/activation';

/**
 * Switch URL redirects off through its activation control, the one door the platform allows to
 * `url_redirects.enabled`; the answer switches it back on and is recorded in `restorations`.
 *
 * Back on is the state it was found in, which the spec requires before it starts. The setting
 * then holds `true` where it may have held no value at all: the activation control refuses to
 * be reset to its default, and either way the module is on.
 */
export async function switchUrlRedirectsOff(admin: AdminApi, restorations: Restorations): Promise<() => Promise<void>> {
  const { globalValue } = await admin.ok<{ globalValue: unknown }>('GET', ENABLED_SETTING, undefined, 200);
  expect(globalValue, 'url_redirects must be on before this runs').not.toBe(false);
  const restore = restorations.add('switch url_redirects back on', async () => {
    await admin.ok('POST', ACTIVATION, { active: true }, 200);
  });
  await admin.ok('POST', ACTIVATION, { active: false }, 200);
  return restore;
}
