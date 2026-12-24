import type {
  CartMergeOutcome,
  CartMergeOutcomePublic,
  CustomerSignInCompletion,
  CustomerSignInCompletionInput,
  CustomerSignInStep,
} from '@endora-commerce/contracts';

/**
 * The hook a composition may still contribute as `organizationsLoginHook`.
 *
 * A contributed hook still runs, before the steps: a basket it merged is no longer active, so the step of
 * `carts` finds nothing to merge again (issue #3096).
 *
 * @deprecated since 0.117.0; use a step registered in `customerSignInStepRegistry` instead.
 */
export type OrganizationsLoginHook = (ctx: {
  customerAccountId: string;
  /** Null for no-org Customer accounts (feature 026 US2). */
  organizationId: string | null;
  anonymousCartToken?: string;
  /** `compare_token` cookie value, if the caller was building an anonymous comparison. */
  anonymousCompareToken?: string;
  /** Issue #1188 — the sign-in's channel when its request carries none; absent: the resolved one. */
  salesChannelId?: string;
}) => Promise<{ cartMerge?: CartMergeOutcome }>;

export interface CustomerSignInSteps {
  /** The registered steps whose module is present, asked at every sign-in. */
  steps(): readonly CustomerSignInStep[];
  /** The contributed hook, read at every sign-in; `null` when the composition contributes none. */
  contributedHook(): OrganizationsLoginHook | null;
}

/**
 * What a completed customer sign-in does beyond issuing the session (issues #368, #3096): run the steps the
 * modules registered — `carts` merges the guest basket (feature 027 R-09 / feature 037), `comparisons` takes
 * the guest comparison over — and say what the response does with the basket's cookie. The password sign-in
 * calls it directly; a route that establishes the session itself calls it through
 * `customerSignInCompletionPort`.
 *
 * Every step is best-effort: a thrown error MUST NOT break the sign-in (037 FR-007/FR-008) nor keep the
 * other steps from running, so it is logged and answered as "nothing merged". Reading the hook and the
 * registered steps is held to the same rule: the session exists by the time this runs.
 *
 * The cookie is cleared when the source token has been consumed (adopted / merged) or pointed at an empty
 * basket (noop_empty). A failure and noop_no_anon both leave it alone — failure so the buyer can retry on
 * the next sign-in, noop_no_anon because there was nothing to clear in the first place (spec R-06). So does
 * skipped_permission (`specs/170-organization-roles/` owner ruling PR-12, FR-030a): the member's role lacks
 * `carts.create`, the guest basket was left unmerged and unchanged, and its cookie still points at it.
 */
export async function completeCustomerSignIn(
  signIn: CustomerSignInSteps,
  input: {
    customerAccountId: string;
    organizationId: string | null;
    cookies: Readonly<Record<string, string | undefined>>;
    log: CustomerSignInCompletionInput['log'];
    /** Issue #1188 — see {@link CustomerSignInCompletionInput.salesChannelId}. */
    salesChannelId?: string | null;
  },
): Promise<CustomerSignInCompletion> {
  const { customerAccountId, organizationId, cookies } = input;
  const salesChannelId = input.salesChannelId ?? null;
  const attempt = async <T>(step: string, run: () => T | Promise<T>): Promise<T | undefined> => {
    try {
      return await run();
    } catch (err) {
      logFailedSignInStep(input, step, err);
      return undefined;
    }
  };

  const answers: (CartMergeOutcome | undefined)[] = [];
  const hook = await attempt('organizationsLoginHook', () => signIn.contributedHook());
  if (hook) answers.push((await attempt('organizationsLoginHook', () => hook(hookInput(input))))?.cartMerge);
  for (const step of (await attempt('customerSignInStepRegistry', () => signIn.steps())) ?? []) {
    const result = await attempt(step.code, () => step.run({ customerAccountId, organizationId, cookies, salesChannelId }));
    answers.push(result?.cartMerge);
  }
  // A contributed hook and the step of `carts` may both answer. The one that consumed the guest basket tells
  // what happened to it; the other found nothing to merge.
  const merges = answers.filter((each) => each !== undefined);
  const cartMerge = merges.find((each) => !ANON_CART_COOKIE_KEPT.has(each.outcome)) ?? merges[0];
  if (!cartMerge) return { basketMerge: null, cartMerge: null, clearAnonymousCartCookie: false };
  return {
    basketMerge: narrowCartMergeForHttp(cartMerge),
    cartMerge: null,
    clearAnonymousCartCookie: !ANON_CART_COOKIE_KEPT.has(cartMerge.outcome),
  };
}

/**
 * {@link completeCustomerSignIn} for a route that knows only the account. The session exists already, so an
 * account that cannot be read costs the steps and not the sign-in.
 */
export async function completeCustomerSignInOf(
  signIn: CustomerSignInSteps,
  findAccount: (id: string) => Promise<{ readonly organizationId?: string | null } | null>,
  input: CustomerSignInCompletionInput,
): Promise<CustomerSignInCompletion> {
  let account: Awaited<ReturnType<typeof findAccount>> = null;
  try {
    account = await findAccount(input.customerAccountId);
  } catch (err) {
    logFailedSignInStep(input, 'customerAccountReadPort', err);
  }
  if (!account) return { basketMerge: null, cartMerge: null, clearAnonymousCartCookie: false };
  return completeCustomerSignIn(signIn, { ...input, organizationId: account.organizationId ?? null });
}

/** The one log line of a sign-in step that failed. It names no cookie value. */
function logFailedSignInStep(
  input: Pick<CustomerSignInCompletionInput, 'customerAccountId' | 'cookies' | 'log'>,
  step: string,
  err: unknown,
): void {
  input.log.error(
    { err, step, customerAccountId: input.customerAccountId, hadAnonToken: Boolean(input.cookies['b2b_cart_anon']) },
    'customer_sign_in_step_failed',
  );
}

function hookInput(input: Parameters<typeof completeCustomerSignIn>[1]): Parameters<OrganizationsLoginHook>[0] {
  const cart = input.cookies['b2b_cart_anon'];
  const comparison = input.cookies['compare_token'];
  return {
    customerAccountId: input.customerAccountId,
    organizationId: input.organizationId,
    ...(cart ? { anonymousCartToken: cart } : {}),
    ...(comparison ? { anonymousCompareToken: comparison } : {}),
    ...(input.salesChannelId ? { salesChannelId: input.salesChannelId } : {}),
  };
}

/** The merge outcomes after which the guest basket still exists, so its cookie is kept. */
const ANON_CART_COOKIE_KEPT: ReadonlySet<CartMergeOutcome['outcome']> = new Set(['noop_no_anon', 'skipped_permission']);

/**
 * Collapse the internal `CartMergeOutcome` (with the two `noop_*` variants
 * and the line-count diagnostics) into the storefront-facing shape that
 * exposes only `outcome ∈ {adopted, merged, noop}` and the destination
 * cart id. See specs/037-cart-merge-on-login/contracts/cart-merge.md § 1.
 */
function narrowCartMergeForHttp(internal: CartMergeOutcome): CartMergeOutcomePublic {
  // `skipped_permission` (owner ruling PR-12, `specs/170-organization-roles/`)
  // changed nothing the buyer sees in their own basket, so it is a `noop` here.
  const outcome =
    internal.outcome === 'noop_empty' ||
    internal.outcome === 'noop_no_anon' ||
    internal.outcome === 'skipped_permission'
      ? 'noop'
      : internal.outcome;
  return { outcome, destinationCartId: internal.destinationCartId };
}
