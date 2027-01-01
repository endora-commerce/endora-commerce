import { randomUUID } from 'node:crypto';
import { isUuidShape } from '@endora-commerce/contracts';
import { StorefrontApiError, type RequestContext } from '../../../../../lib/api/client';
import { getMyReturn, getWithdrawalAvailability, listMyReturns, submitWithdrawal } from '../../../../../lib/api/returns';
import { localizePath } from '../../../../../lib/i18n/locale-path';
import {
  WITHDRAWAL_DRAFT_AT_COOKIE,
  WITHDRAWAL_DRAFT_COOKIE,
  WITHDRAWAL_DRAFT_MAX_AGE,
  WITHDRAWAL_ERRORS_ID,
  encodeWithdrawalDraft,
  withdrawalDraftOf,
  withdrawalDraftPathOf,
  withdrawalHref,
  withdrawalRequestOf,
  type WithdrawalDraft,
} from '../../../../../lib/returns/withdrawal';
import { getServerContext } from '../../../../../lib/server-context';
import { getSessionCookie } from '../../../../../lib/session';

export const dynamic = 'force-dynamic';

/**
 * `POST /orders/:id/withdraw/submit` — both steps of the withdrawal function (issue #905), without
 * JavaScript. The form's post is a draft and files nothing: it answers `303` to the review. The
 * review's post, `step=confirm`, holds the whole statement and files it once per submission id, so
 * a second click or a retry after a lost answer names the same statement. A failure answers `303`
 * back with the answers kept in a cookie of this order's withdrawal pages only.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { ctx, urlState, modules } = await getServerContext();
  const { id } = await params;
  if (!isUuidShape(id) || !modules.isPresent('returns')) return new Response(null, { status: 404 });
  const at = (path: string): string => (urlState ? localizePath(path, urlState) : path);
  const form = withdrawalHref(id);
  const refused = `${form}#${WITHDRAWAL_ERRORS_ID}`;
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  const draftAt = (path: string, value: string, maxAge: number): string =>
    `${WITHDRAWAL_DRAFT_COOKIE}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
  const here = at(form);
  const cookie = (value: string, maxAge: number): string => draftAt(here, value, maxAge);
  // Issue #905 — the draft of another order, which this one takes the place of, goes; and where the
  // draft is, or that there is none, is said to the whole shop, for the sign-out.
  const before = withdrawalDraftPathOf(cookieOf(request, WITHDRAWAL_DRAFT_AT_COOKIE));
  const seeOther = (path: string, setCookie?: string): Response => {
    const headers = new Headers({ Location: at(path), 'Cache-Control': 'no-store' });
    if (setCookie) {
      const keeps = !/; Max-Age=0;/.test(setCookie);
      if (before !== null && before !== here) headers.append('Set-Cookie', draftAt(before, '', 0));
      headers.append('Set-Cookie', setCookie);
      headers.append(
        'Set-Cookie',
        `${WITHDRAWAL_DRAFT_AT_COOKIE}=${keeps ? encodeURIComponent(here) : ''}; Path=/; Max-Age=${keeps ? WITHDRAWAL_DRAFT_MAX_AGE : 0}; HttpOnly; SameSite=Lax${secure}`,
      );
    }
    return new Response(null, { status: 303, headers });
  };
  let session: string | null = null;
  const keep = async (path: string, draft: WithdrawalDraft): Promise<Response> => {
    const value = encodeWithdrawalDraft(draft) ?? (await encodedByPlace(draft));
    if (value !== null) return seeOther(path, cookie(value, WITHDRAWAL_DRAFT_MAX_AGE));
    const short = encodeWithdrawalDraft({ ...draft, lines: [], errors: ['too_many_lines'] });
    return seeOther(refused, short === null ? undefined : cookie(short, WITHDRAWAL_DRAFT_MAX_AGE));
  };
  // Issue #943 — an order of up to 1,000 lines: the lines go by their place among the order's,
  // which only the order's own lines can say. Without them the draft does not fit, as before.
  const encodedByPlace = async (draft: WithdrawalDraft): Promise<string | null> => {
    if (!session || draft.lines.length === 0) return null;
    try {
      return encodeWithdrawalDraft(draft, await getWithdrawalAvailability(session, id, ctx));
    } catch {
      return null;
    }
  };

  let data: FormData;
  try {
    data = await request.formData();
  } catch {
    return seeOther(form);
  }
  const confirming = data.get('step') === 'confirm';
  const sent = String(data.get('submissionId') ?? '');
  const draft = withdrawalDraftOf(data, confirming && isUuidShape(sent) ? sent : randomUUID());

  session = await getSessionCookie();
  if (!session) return keep(`/login?next=${encodeURIComponent(form)}`, draft);

  const read = withdrawalRequestOf(draft);
  if ('errors' in read) return keep(refused, { ...draft, errors: read.errors });
  if (!confirming) return keep(`${form}/review`, draft);

  try {
    const { returnCase } = await submitWithdrawal(session, id, read.body, ctx);
    return seeOther(`${form}/received?case=${returnCase.id}`, cookie('', 0));
  } catch (error) {
    const known = error instanceof StorefrontApiError ? error : null;
    if (known?.status === 401) return keep(`/login?next=${encodeURIComponent(form)}`, draft);
    // Issue #3802 — the whole order was withdrawn in another tab: the receipt of that statement,
    // not a form that says there is nothing left.
    if (known?.code === 'RETURN_WITHDRAWAL_UNAVAILABLE' && draft.scope === 'whole_order') {
      const filed = (known.details as { reason?: unknown } | undefined)?.reason === 'nothing_to_withdraw'
        ? await wholeOrderCase(session, id, ctx)
        : null;
      if (filed) return seeOther(`${form}/received?case=${filed}`, cookie('', 0));
    }
    // The form says itself why it is not available any more, and whose order it is not.
    if (known?.code === 'RETURN_WITHDRAWAL_UNAVAILABLE' || known?.status === 404) return seeOther(form, cookie('', 0));
    // The key belongs to a withdrawal cancelled since: a new statement gets a new one.
    if (known?.code === 'RETURN_WITHDRAWAL_CANCELLED') {
      return keep(refused, { ...draft, submissionId: randomUUID(), errors: ['cancelled'] });
    }
    // The key belongs to a statement with other content: what was changed since is a new one.
    if (known?.code === 'RETURN_WITHDRAWAL_SUBMISSION_ID_USED') {
      return keep(refused, { ...draft, submissionId: randomUUID(), errors: ['changed'] });
    }
    if (known?.code === 'RETURN_WITHDRAWAL_CUSTOMER_ONLY') return keep(refused, { ...draft, errors: ['customer_only'] });
    if (known?.code === 'RETURN_WITHDRAWAL_RATE_LIMITED') {
      const minutes = Number((known.details as { minutes?: unknown } | undefined)?.minutes);
      return keep(`${form}/review#${WITHDRAWAL_ERRORS_ID}`, { ...draft, errors: [`rate_limited:${Number.isInteger(minutes) ? minutes : 60}`] });
    }
    if (known && known.status >= 400 && known.status < 500 && known.status !== 429) {
      return keep(refused, { ...draft, errors: ['refused'] });
    }
    // Nobody knows whether it arrived: the same id is sent again, and names the same statement.
    return keep(`${form}/review#${WITHDRAWAL_ERRORS_ID}`, { ...draft, errors: ['failed'] });
  }
}

/** The live case of the whole-order statement already made for this order; `null` when there is none, or it cannot be read. */
async function wholeOrderCase(session: string, orderId: string, ctx: RequestContext): Promise<string | null> {
  try {
    const cases = (await listMyReturns(session, ctx)).filter(
      (c) => c.orderId === orderId && c.kind === 'return' && c.statusCode !== 'cancelled',
    );
    for (const { id } of cases) {
      const statement = (await getMyReturn(session, id, ctx)).withdrawalStatement;
      if (statement?.orderId === orderId && statement.scope === 'whole_order') return id;
    }
  } catch {
    // The form then says how the order stands.
  }
  return null;
}

/** One cookie of the request, as sent. */
function cookieOf(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return null;
}
