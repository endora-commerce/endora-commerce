/**
 * Result state for the PDP one-click buy server action (`useActionState`).
 *
 * Success never returns here — the action redirects to the gateway or the order
 * page. A refusal returns `{ status: 'error', message }` so the buyer stays on
 * the product page (issue #2626), the same pattern as {@link AddToCartResult}.
 */
export type OneClickResult = { status: 'idle' } | { status: 'error'; message: string };

export const ONE_CLICK_IDLE: OneClickResult = { status: 'idle' };
