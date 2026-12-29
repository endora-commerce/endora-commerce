import { createHash } from 'node:crypto';
import {
  BANK_ACCOUNT_NUMBER_INPUT_MAX,
  isUuidShape,
  submitWithdrawalRequestSchema,
  type SubmitWithdrawalRequest,
  type WithdrawalAvailability,
} from '@endora-commerce/contracts';

/**
 * The consumer's withdrawal from a contract (issue #905, Directive 2011/83 art. 11a): the form, the
 * review and the receipt of one order. The review posts everything it shows, so what is confirmed is
 * what was read; the cookie only brings the answers back to the form.
 */
export const WITHDRAWAL_DRAFT_COOKIE = 'withdrawal_draft';
/** Seconds: long enough to read the review, not to keep personal data. */
export const WITHDRAWAL_DRAFT_MAX_AGE = 1800;
/**
 * Where the draft is (issue #905): the path of the one order's withdrawal pages its cookie belongs
 * to, in a cookie of the whole shop, so that a sign-out on any page can remove it. The path only —
 * nothing of what the draft holds.
 */
export const WITHDRAWAL_DRAFT_AT_COOKIE = 'withdrawal_draft_at';

/** A withdrawal's pages, with or without a language prefix: the only paths a draft is kept at. */
const DRAFT_PATH = /^(?:\/[a-z]{2,3}(?:-[a-z0-9]{2,8})*)?\/orders\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/withdraw$/i;

/** The path a marker names, or `null` when it names none a draft can be kept at. */
export function withdrawalDraftPathOf(marker: string | null | undefined): string | null {
  if (!marker) return null;
  try {
    const path = decodeURIComponent(marker);
    return DRAFT_PATH.test(path) ? path : null;
  } catch {
    return null;
  }
}
/** Under every browser's 4 KiB per-cookie limit, with room for the name and the attributes. */
const WITHDRAWAL_DRAFT_BUDGET = 3700;

export type WithdrawalLine = WithdrawalAvailability['lines'][number];

export interface WithdrawalDraft {
  readonly submissionId: string;
  readonly consumerName: string;
  readonly confirmationEmail: string;
  readonly scope: 'whole_order' | 'lines';
  readonly lines: ReadonlyArray<{ orderItemId: string; quantity: number }>;
  readonly accountNumber: string;
  readonly transferConsent: boolean;
  readonly errors: readonly string[];
}

export function withdrawalHref(orderId: string): string {
  return `/orders/${encodeURIComponent(orderId)}/withdraw`;
}

/**
 * Where a visitor without a session comes back to after signing in, from a page of the withdrawal:
 * the form of the order the link of the confirmation e-mail names, never the list of orders.
 */
export function withdrawalEntry(pathname: string | null | undefined): string | null {
  if (pathname === '/withdraw') return pathname;
  const id = /^\/orders\/([^/]+)\/withdraw(?:\/|$)/.exec(pathname ?? '')?.[1];
  return id && isUuidShape(id) ? withdrawalHref(id) : null;
}

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** The answers of a post. A line counts when it is ticked; its quantity is a whole number from 1 up. */
export function withdrawalDraftOf(form: FormData, submissionId: string): WithdrawalDraft {
  const lines: Array<{ orderItemId: string; quantity: number }> = [];
  for (const name of new Set(form.keys())) {
    const orderItemId = name.startsWith('include_') ? name.slice('include_'.length) : '';
    if (!isUuidShape(orderItemId)) continue;
    const quantity = Math.trunc(Number(text(form, `qty_${orderItemId}`)));
    lines.push({ orderItemId, quantity: Number.isFinite(quantity) && quantity >= 1 ? quantity : 1 });
  }
  const scope = text(form, 'scope') === 'lines' ? 'lines' : 'whole_order';
  return {
    submissionId,
    consumerName: text(form, 'consumerName'),
    confirmationEmail: text(form, 'confirmationEmail'),
    scope,
    lines: scope === 'lines' ? lines : [],
    // Never a reason to refuse: what is too long to be a number is cut, and reported as a wrong one.
    accountNumber: text(form, 'accountNumber').slice(0, BANK_ACCOUNT_NUMBER_INPUT_MAX),
    transferConsent: form.get('transferConsent') !== null,
    errors: [],
  };
}

/** The request of a draft, or the fields that hold it back. */
export function withdrawalRequestOf(draft: WithdrawalDraft): { body: SubmitWithdrawalRequest } | { errors: string[] } {
  if (draft.scope === 'lines' && draft.lines.length === 0) return { errors: ['lines'] };
  const refund = {
    ...(draft.accountNumber ? { accountNumber: draft.accountNumber } : {}),
    ...(draft.transferConsent ? { transferConsent: true } : {}),
  };
  const parsed = submitWithdrawalRequestSchema.safeParse({
    submissionId: draft.submissionId,
    consumerName: draft.consumerName,
    confirmationEmail: draft.confirmationEmail,
    scope: draft.scope,
    ...(draft.scope === 'lines' ? { lines: draft.lines } : {}),
    ...(Object.keys(refund).length > 0 ? { refund } : {}),
    confirm: true,
  });
  if (parsed.success) return { body: parsed.data };
  return { errors: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'failed')))] };
}

export interface ChosenLine {
  readonly line: WithdrawalLine;
  readonly quantity: number;
}

/** The lines a withdrawal may name: returnable, with units left. */
export function openLines(availability: Pick<WithdrawalAvailability, 'lines'>): WithdrawalLine[] {
  return availability.lines.filter((line) => line.returnable && line.remainingReturnableQty > 0);
}

/** What the draft withdraws from, with no more units than are left: what the review shows and posts. */
export function chosenLines(draft: WithdrawalDraft, availability: Pick<WithdrawalAvailability, 'lines'>): ChosenLine[] {
  const open = openLines(availability);
  if (draft.scope === 'whole_order') return open.map((line) => ({ line, quantity: line.remainingReturnableQty }));
  return open.flatMap((line) => {
    const chosen = draft.lines.find((l) => l.orderItemId === line.orderItemId);
    return chosen ? [{ line, quantity: Math.min(chosen.quantity, line.remainingReturnableQty) }] : [];
  });
}

/** The first characters of a line's id: enough to tell the lines of one order apart. */
const LINE_KEY = 12;

/** Marks the lines kept by their place in the order rather than by their ids (issue #943). */
const BY_PLACE = '~';

/** Which lines, in which order: a draft kept by place is read only against the same ones. */
function linesPrint(availability: Pick<WithdrawalAvailability, 'lines'>): string {
  const ids = availability.lines.map((l) => l.orderItemId).join(',');
  return createHash('sha256').update(ids).digest('base64url').slice(0, 8);
}

/**
 * The chosen lines by their place among the order's lines (issue #943): a character a line — `-` not
 * chosen, `*` all that is left of it, `1`–`9` that many — and a larger quantity in base 36 between
 * brackets. An order of 1,000 lines fits where 1,000 ids could not.
 */
function linesByPlace(lines: WithdrawalDraft['lines'], availability: Pick<WithdrawalAvailability, 'lines'>): string {
  const chosen = new Map(lines.map((l) => [l.orderItemId, l.quantity]));
  const marks = availability.lines.map(({ orderItemId, remainingReturnableQty }) => {
    const quantity = chosen.get(orderItemId);
    if (quantity === undefined) return '-';
    if (quantity === remainingReturnableQty) return '*';
    return quantity >= 1 && quantity <= 9 ? String(quantity) : `(${quantity.toString(36)})`;
  });
  return `${BY_PLACE}${linesPrint(availability)}${BY_PLACE}${marks.join('').replace(/-+$/, '')}`;
}

function linesOfPlaces(picked: string, availability: Pick<WithdrawalAvailability, 'lines'>): WithdrawalDraft['lines'] {
  const [, print = '', marks = ''] = picked.split(BY_PLACE);
  if (print !== linesPrint(availability)) return [];
  const tokens = marks.match(/\([0-9a-z]+\)|./g) ?? [];
  return availability.lines.flatMap(({ orderItemId, remainingReturnableQty }, place) => {
    const token = tokens[place] ?? '-';
    const quantity = token === '*' ? remainingReturnableQty : token.startsWith('(') ? parseInt(token.slice(1, -1), 36) : Number(token);
    return Number.isInteger(quantity) && quantity >= 1 ? [{ orderItemId, quantity }] : [];
  });
}

/**
 * The draft as a cookie value, or `null` when it does not fit. The chosen lines go by their ids; given
 * the order's lines, a draft too large for that goes by their places instead, so an order of 1,000
 * lines fits (issue #943).
 */
export function encodeWithdrawalDraft(
  draft: WithdrawalDraft,
  availability?: Pick<WithdrawalAvailability, 'lines'>,
): string | null {
  const { lines, ...rest } = draft;
  const head = Buffer.from(JSON.stringify(rest), 'utf8').toString('base64url');
  const byId = `${head}.${lines.map((l) => `${l.orderItemId.replaceAll('-', '').slice(0, LINE_KEY)}:${l.quantity}`).join('_')}`;
  if (byId.length <= WITHDRAWAL_DRAFT_BUDGET) return byId;
  if (!availability) return null;
  const byPlace = `${head}.${linesByPlace(lines, availability)}`;
  return byPlace.length <= WITHDRAWAL_DRAFT_BUDGET ? byPlace : null;
}

export function decodeWithdrawalDraft(
  raw: string | undefined,
  availability: Pick<WithdrawalAvailability, 'lines'>,
): WithdrawalDraft | null {
  if (!raw) return null;
  const [head = '', picked = ''] = raw.split('.');
  try {
    const d = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as Record<string, unknown>;
    const str = (key: string): string => (typeof d[key] === 'string' ? d[key] : '');
    if (!isUuidShape(str('submissionId'))) return null;
    const quantities = new Map(picked.split('_').map((p) => p.split(':') as [string, string]));
    return {
      submissionId: str('submissionId'),
      consumerName: str('consumerName'),
      confirmationEmail: str('confirmationEmail'),
      scope: d['scope'] === 'lines' ? 'lines' : 'whole_order',
      lines: picked.startsWith(BY_PLACE)
        ? linesOfPlaces(picked, availability)
        : availability.lines.flatMap(({ orderItemId }) => {
            const quantity = Number(quantities.get(orderItemId.replaceAll('-', '').slice(0, LINE_KEY)));
            return Number.isInteger(quantity) && quantity >= 1 ? [{ orderItemId, quantity }] : [];
          }),
      accountNumber: str('accountNumber'),
      transferConsent: d['transferConsent'] === true,
      errors: Array.isArray(d['errors']) ? d['errors'].filter((e): e is string => typeof e === 'string') : [],
    };
  } catch {
    return null;
  }
}

/** Where a page of the withdrawal says what went wrong; a refused post leads the browser there. */
export const WITHDRAWAL_ERRORS_ID = 'withdraw-errors';

/** A date, or a date and time with its zone, in the zone the shop counts the period in. */
export function withdrawalDate(iso: string, locale: string, timeZone: string, withTime = false): string {
  const time = withTime ? ({ hour: '2-digit', minute: '2-digit', timeZoneName: 'short' } as const) : {};
  return new Date(iso).toLocaleString(locale, { year: 'numeric', month: 'long', day: 'numeric', ...time, timeZone });
}

/** Sent in the days of grace after the statutory period: accepted, and left to the shop to judge. */
export function isPastStatutoryPeriod(availability: Pick<WithdrawalAvailability, 'periodEndsAt'>, now = new Date()): boolean {
  return availability.periodEndsAt !== null && now.getTime() > Date.parse(availability.periodEndsAt);
}

/** The end of the shop's own, longer return period while it runs after the statutory one; nobody is late in it. */
export function runningShopPeriod(
  availability: Pick<WithdrawalAvailability, 'periodEndsAt' | 'shopPeriodEndsAt'>,
  now = new Date(),
): string | null {
  const endsAt = availability.shopPeriodEndsAt;
  return endsAt && isPastStatutoryPeriod(availability, now) && now.getTime() <= Date.parse(endsAt) ? endsAt : null;
}
