import { verifyEmail } from '../../../../lib/api/auth';
import { StorefrontApiError } from '../../../../lib/api/client';
import { localizePath } from '../../../../lib/i18n/locale-path';
import { getServerContext } from '../../../../lib/server-context';

export const dynamic = 'force-dynamic';

/**
 * `POST /verify/continue`: the button of the verification page redeems the link
 * and answers `303` to that page's outcome, so a reload posts nothing again.
 *
 * A link the backend refuses (400) lands on `invalid`, whatever was wrong with
 * it. A backend that did not answer, or failed, says nothing about the link:
 * back to the button.
 */
export async function POST(request: Request): Promise<Response> {
  const { ctx, urlState } = await getServerContext();
  const seeOther = (path: string): Response =>
    new Response(null, {
      status: 303,
      headers: { Location: localizePath(path, urlState), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    });
  let token = '';
  try {
    const value = (await request.formData()).get('token');
    if (typeof value === 'string') token = value.trim();
  } catch {
    // Not a form: no token.
  }
  if (!token) return seeOther('/verify?status=invalid');
  try {
    await verifyEmail(token, ctx);
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 400) return seeOther('/verify?status=invalid');
    return seeOther(`/verify?token=${encodeURIComponent(token)}&error=failed`);
  }
  return seeOther('/verify?status=done');
}
