import { z } from 'zod';
import { uuidSchema } from './common.js';
import { readCsvCell } from './csv-cell.js';
import { delimiterOf, parseCsv } from './csv-codec.js';
import { normalizeRequestPath } from './url-redirect-matcher.js';
import { urlRedirectTierSchema } from './url-redirects.js';

/**
 * The map tester of URL redirects — `specs/213-url-redirects/` User Story 7, research R-9,
 * `contracts/admin-api.md` §4, data-model.md §5.
 *
 * A **simulate** evaluates a list of addresses against a channel's rules as compiled, with no
 * network request, and answers inline; it persists nothing. A **live** run requests each address
 * from a storefront, in a worker, and keeps its rows for 14 days. Neither shape carries the
 * tester's basic credentials: they stay in the secret setting on the server.
 */

/** The longest list one run takes (ruling OQ-5); a longer one is refused `URL_REDIRECT_TEST_LIMIT_REACHED`. */
export const URL_REDIRECT_TEST_ADDRESSES_MAX = 10_000;
/** The most requests one live run makes, hops included (ruling OQ-5). */
export const URL_REDIRECT_TEST_REQUESTS_MAX = 50_000;
/** The most redirects followed from one address. */
export const URL_REDIRECT_TEST_MAX_HOPS = 10;
/** How long a live run and its rows are kept. */
export const URL_REDIRECT_TEST_RUN_RETENTION_DAYS = 14;
/** The longest address or expected target a row may hold. */
export const URL_REDIRECT_TEST_URL_MAX = 2048;

/** One address to test, with the address it should end at when the operator knows it. */
export const urlRedirectTestRowSchema = z
  .object({
    url: z.string().trim().min(1).max(URL_REDIRECT_TEST_URL_MAX),
    expected: z.string().trim().min(1).max(URL_REDIRECT_TEST_URL_MAX).optional(),
  })
  .strict();
export type UrlRedirectTestRow = z.infer<typeof urlRedirectTestRowSchema>;

/** Exactly one of `rows` and `csv` (a pasted list or an uploaded file, read by {@link urlRedirectTestRowsFromText}). */
function oneList(body: { rows?: unknown; csv?: unknown }, ctx: z.RefinementCtx): void {
  if ((body.rows === undefined) === (body.csv === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Send either rows or csv.', path: ['rows'] });
  }
}

const listShape = {
  channelId: uuidSchema,
  /** Not capped here: a list over {@link URL_REDIRECT_TEST_ADDRESSES_MAX} is the limit refusal. */
  rows: z.array(urlRedirectTestRowSchema).min(1).optional(),
  csv: z.string().min(1).optional(),
};

/** `POST /api/v1/admin/url-redirects/test-runs/simulate`. */
export const urlRedirectSimulateBodySchema = z.object(listShape).strict().superRefine(oneList);
export type UrlRedirectSimulateBody = z.infer<typeof urlRedirectSimulateBodySchema>;

/** `POST /api/v1/admin/url-redirects/test-runs/live`: the storefront address the run starts from, and the list. */
export const urlRedirectLiveBodySchema = z
  .object({ ...listShape, baseUrl: z.string().trim().min(1).max(512) })
  .strict()
  .superRefine(oneList);
export type UrlRedirectLiveBody = z.infer<typeof urlRedirectLiveBodySchema>;

/**
 * The rows of a pasted list or a CSV file: one address per line, optionally followed by the
 * expected target; a first line reading `url` (any case) is a header. Blank lines are skipped, a
 * file saved with `;` is read as such, and the apostrophe a spreadsheet export puts before a
 * formula lead is dropped. Rows are not validated here; the body schema does that.
 */
export function urlRedirectTestRowsFromText(text: string): UrlRedirectTestRow[] {
  const lines = parseCsv(text, { delimiter: delimiterOf(text) })
    .map((cells) => cells.map((cell) => readCsvCell(cell.trim())))
    .filter((cells) => cells.some((cell) => cell !== ''));
  if (lines.length > 0 && (lines[0]?.[0] ?? '').toLowerCase() === 'url') lines.shift();
  return lines.map((cells) => {
    const url = cells[0] ?? '';
    const expected = cells[1] ?? '';
    return expected === '' ? { url } : { url, expected };
  });
}

/**
 * Whether a row's line can be an address at all: a path from the root or an `http(s)` address whose
 * path a request can have. `/old page` is one (a browser encodes the space); `old page` is not.
 */
export function isTestableAddress(url: string): boolean {
  const text = url.trim();
  const origin = /^https?:\/\/[^\s/?#]+/i.exec(text);
  const path = origin === null ? text : text.slice(origin[0].length);
  if (origin === null ? !path.startsWith('/') : path !== '' && !/^[/?#]/.test(path)) return false;
  return normalizeRequestPath(path, { caseSensitive: false }) !== null;
}

/**
 * A simulated row's outcome. `pass` and `fail` are only for a row compared with an expected address;
 * a row without one says what happened: `redirected`, `gone` (a rule answers 410) or `no_rule`.
 * `not_an_address`: the line is no address ({@link isTestableAddress}). `restricted`: a rule whose target only some signed-in visitors may
 * see answers the address — anonymous visitors get a 404 (research R-20).
 */
export const URL_REDIRECT_SIMULATE_OUTCOMES = [
  'pass',
  'fail',
  'redirected',
  'gone',
  'no_rule',
  'not_an_address',
  'loop',
  'too_many_hops',
  'restricted',
] as const;
export const urlRedirectSimulateOutcomeSchema = z.enum(URL_REDIRECT_SIMULATE_OUTCOMES);

/**
 * A live row's outcome (data-model.md §5). `pass` and `fail` are only for a row compared with an
 * expected address: `pass` needs that address and a final status under 400. A row without one is
 * `redirected`, `gone` (it ends in a 410) or `not_redirected`. A line that is no address is
 * `not_an_address`, with that `errorCode` as well: nothing is requested for it.
 */
export const URL_REDIRECT_LIVE_OUTCOMES = [
  'pass',
  'fail',
  'redirected',
  'gone',
  'not_redirected',
  'not_an_address',
  'loop',
  'too_many_hops',
  'left_allowed_hosts',
  'restricted_not_checked',
  'error',
] as const;
export const urlRedirectLiveOutcomeSchema = z.enum(URL_REDIRECT_LIVE_OUTCOMES);
/** The `errorCode` of a live row whose line is no address. */
export const URL_REDIRECT_TEST_NOT_AN_ADDRESS = 'not_an_address';
export type UrlRedirectLiveOutcome = z.infer<typeof urlRedirectLiveOutcomeSchema>;

/** One simulated address: what the rules do with it, hop by hop. */
export const urlRedirectSimulatedRowSchema = z
  .object({
    rowNumber: z.number().int().min(1),
    inputUrl: z.string(),
    expectedUrl: z.string().nullable(),
    /** The tier of the rule that answered the first hop; `none` when no rule did. */
    tier: urlRedirectTierSchema,
    /** The first rule's status; `null` when no rule answers the address. */
    firstStatus: z.number().int().nullable(),
    hops: z.number().int().min(0),
    /** Where the chain ends: the address the storefront then serves as it would without a rule. */
    finalUrl: z.string(),
    /** `410` when the chain ends with a rule answering "gone"; `null` when the storefront answers on its own. */
    finalStatus: z.number().int().nullable(),
    outcome: urlRedirectSimulateOutcomeSchema,
    /** `ruleId`: the rule, or for a former key its owner redirects, the id of its read-only row in the rule list. */
    chain: z.array(z.object({ url: z.string(), status: z.number().int(), ruleId: z.string() }).strict()),
    /**
     * The first product or blog former key on the way, and whether its owner redirects it now.
     * `false`: `seo` is off, or the entity has no page in this language.
     */
    formerKey: z.object({ entityType: z.string(), redirects: z.boolean() }).strict().nullable(),
  })
  .strict();
export type UrlRedirectSimulatedRow = z.infer<typeof urlRedirectSimulatedRowSchema>;

export const urlRedirectSimulateResponseSchema = z
  .object({
    data: z
      .object({
        channelId: uuidSchema,
        rows: z.array(urlRedirectSimulatedRowSchema),
        counts: z
          .object({
            total: z.number().int().min(0),
            passed: z.number().int().min(0),
            failed: z.number().int().min(0),
            /** Rows without an expected address that a rule redirects, or answers with 410. */
            redirected: z.number().int().min(0),
            gone: z.number().int().min(0),
            /** Rows without an expected address that no rule matches. */
            noRule: z.number().int().min(0),
            notAddresses: z.number().int().min(0),
            restricted: z.number().int().min(0),
            loops: z.number().int().min(0),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();
export type UrlRedirectSimulateResponse = z.infer<typeof urlRedirectSimulateResponseSchema>;

/** One live run (data-model.md §5). */
export const urlRedirectTestRunSchema = z
  .object({
    id: uuidSchema,
    salesChannelId: uuidSchema,
    /** The origin the run started from. */
    baseUrl: z.string(),
    /** `own_origin`: the channel's own storefront; `allow_listed`: a host on `url_redirects.tester_allowed_hosts`. */
    baseKind: z.enum(['own_origin', 'allow_listed']),
    status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
    total: z.number().int().min(0),
    /** Rows compared with an expected address that ended there. */
    passed: z.number().int().min(0),
    failed: z.number().int().min(0),
    errored: z.number().int().min(0),
    createdByAdminUserId: uuidSchema,
    /** The author's name, as `UrlRedirectOperation.requestedByName` (213 T160); `null` when it cannot be read. */
    createdByName: z.string().nullable(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
    expiresAt: z.string(),
  })
  .strict();
export type UrlRedirectTestRun = z.infer<typeof urlRedirectTestRunSchema>;

/** One row of a live run. `finalUrl` and the chain's addresses are what the storefront answered. */
export const urlRedirectTestResultSchema = z
  .object({
    rowNumber: z.number().int().min(1),
    inputUrl: z.string(),
    expectedUrl: z.string().nullable(),
    firstStatus: z.number().int().nullable(),
    hops: z.number().int().min(0),
    finalUrl: z.string().nullable(),
    finalStatus: z.number().int().nullable(),
    outcome: urlRedirectLiveOutcomeSchema,
    errorCode: z.string().nullable(),
    chain: z.array(z.object({ url: z.string(), status: z.number().int() }).strict()),
  })
  .strict();
export type UrlRedirectTestResult = z.infer<typeof urlRedirectTestResultSchema>;

export const urlRedirectTestRunListResponseSchema = z.object({ data: z.array(urlRedirectTestRunSchema) }).strict();

/** `GET /test-runs/:id?offset=&limit=`: the run and one page of its rows, in row order. */
export const urlRedirectTestRunResultsQuerySchema = z
  .object({
    offset: z.coerce.number().int().min(0).default(0),
    limit: z.coerce.number().int().min(1).max(1_000).default(200),
  })
  .strict();

export const urlRedirectTestRunDetailResponseSchema = z
  .object({
    data: z
      .object({
        run: urlRedirectTestRunSchema,
        results: z.array(urlRedirectTestResultSchema),
        /** The offset of the next page; `null` after the last. */
        nextOffset: z.number().int().min(0).nullable(),
      })
      .strict(),
  })
  .strict();
export type UrlRedirectTestRunDetail = z.infer<typeof urlRedirectTestRunDetailResponseSchema>['data'];

/** The columns of `GET /test-runs/:id/results.csv` and of the simulate file the admin builds; every cell through `csvCell`. */
export const URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS = [
  'row',
  'url',
  'expected',
  'first_status',
  'hops',
  'final_url',
  'final_status',
  'outcome',
  'error',
  'chain',
] as const;
