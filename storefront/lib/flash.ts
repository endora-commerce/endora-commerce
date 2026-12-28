/**
 * The one-time notices a page shows after a redirect, and the address that forgets one.
 *
 * A page may read a cookie while it renders and may not change one: Next.js allows
 * `cookies().set/delete` in a server action or a route handler only, and throws in a render, which
 * fails the whole page. So the render reads the notice, and once the browser shows it
 * `components/ForgetFlash.tsx` asks `app/api/flash/route.ts` to drop its cookie.
 */
export type Flash = 'cart-merge' | 'recovery-codes';

/** Where the browser forgets each notice. */
export const FORGET_FLASH: Readonly<Record<Flash, string>> = {
  'cart-merge': '/api/flash?name=cart-merge',
  'recovery-codes': '/api/flash?name=recovery-codes',
};

/** The notice a request names, or `null`. */
export function flashOf(value: string | null): Flash | null {
  return value === 'cart-merge' || value === 'recovery-codes' ? value : null;
}
