import { flashOf } from '../../../lib/flash';
import { clearFlash } from '../../../lib/session';

/**
 * `POST /api/flash?name=<notice>` — forgets a one-time notice the browser has shown
 * (`lib/flash.ts`). It answers the visitor's own cookie only and reads nothing else.
 */
export async function POST(request: Request): Promise<Response> {
  const flash = flashOf(new URL(request.url).searchParams.get('name'));
  const headers = { 'Cache-Control': 'no-store' };
  if (flash === null) return new Response(null, { status: 400, headers });
  await clearFlash(flash);
  return new Response(null, { status: 204, headers });
}
