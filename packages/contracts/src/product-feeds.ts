// Product Feed module — feature 067 contract surface.
// Single file with logical sections (matching the convention used by every
// other module in @endora-commerce/contracts):
//   (1) Enumerations (provider, output format, granularity, run status, …).
//   (2) Scheduling primitives (cron expression, IANA timezone, schedule).
//   (3) The product-selection rule AST.
//   (4) Feed Template and template-field DTOs.
//   (5) Draft evaluation — template preview and selection match count.
//   (6) Product Feed DTOs (binding, schedule, token).
//   (7) Runs, issues and artefacts.
//   (8) Provider taxonomies and category mappings.
//   (9) The template portability envelope.
//  (10) Module error codes.
//  (11) Settings codes (Settings module, group `product_feeds`).

import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { collectionEnvelope, dataEnvelope } from './envelopes.js';
import { ERROR_CODES } from './errors.js';
import { listQuerySchema, paginationSchema } from './pagination.js';
import { pinnedPriceBookUnpublishableReasonSchema } from './price-lists.js';

// ---------------------------------------------------------------------------
// (1) Enumerations
// ---------------------------------------------------------------------------

/** Providers the module knows how to shape output for. `custom` is operator-authored. */
export const feedProviderCodeSchema = z.enum([
  'google_merchant',
  'meta',
  'amazon',
  'ebay',
  'allegro',
  'custom',
]);
export type FeedProviderCode = z.infer<typeof feedProviderCodeSchema>;

/**
 * Only Google and Meta publish a category taxonomy. A revision of one reaches
 * the platform either bundled with the image or from an optional, off-by-default
 * check (FR-077, FR-086); generation reads the revision in force and contacts
 * nobody either way.
 */
export const taxonomyProviderCodeSchema = z.enum(['google_merchant', 'meta']);
export type TaxonomyProviderCode = z.infer<typeof taxonomyProviderCodeSchema>;

/**
 * What the generated file is.
 *
 * `txt` is tab-separated like `tsv` and differs only in extension and media
 * type — several marketplace importers (Google Merchant's own flat file among
 * them) accept nothing else, and renaming the file is exactly the kind of step
 * an operator should not have to know about.
 *
 * `xlsx` is the real Office Open XML workbook, not a spreadsheet-flavoured
 * text file. The legacy binary `.xls` (BIFF8) is deliberately absent: it is
 * superseded, and nothing in this stack can write it.
 */
export const feedOutputFormatSchema = z.enum(['xml', 'csv', 'tsv', 'txt', 'xlsx']);
export type FeedOutputFormat = z.infer<typeof feedOutputFormatSchema>;

/** Formats that lay one item per row across fixed columns (everything but XML). */
export const TABULAR_FEED_FORMATS = ['csv', 'tsv', 'txt', 'xlsx'] as const satisfies readonly FeedOutputFormat[];

export function isTabularFeedFormat(format: FeedOutputFormat): boolean {
  return (TABULAR_FEED_FORMATS as readonly string[]).includes(format);
}

export const feedItemGranularitySchema = z.enum(['product', 'variant']);
export type FeedItemGranularity = z.infer<typeof feedItemGranularitySchema>;

export const feedPricePresentationSchema = z.enum(['net', 'gross']);
export type FeedPricePresentation = z.infer<typeof feedPricePresentationSchema>;

/**
 * Closed catalogue of value sources a template field may bind to (FR-003).
 *
 * `attribute` and `custom_field` are two names for one registry: since feature
 * 061 a product attribute IS a product-host Custom Field definition carrying a
 * catalog extension. Both are accepted so a document exported from either
 * vocabulary imports cleanly; both resolve through the same definitions read.
 */
export const feedFieldSourceKindSchema = z.enum([
  'product_id',
  'sku',
  'name',
  'description',
  'slug',
  'product_type',
  'brand',
  'attribute',
  'custom_field',
  'price',
  'sale_price',
  'availability',
  'stock_quantity',
  'link',
  'image_link',
  'additional_image_link',
  'category_path',
  'provider_category',
  'grouping_id',
  /**
   * Issue #430 — a sub-cent unit price is published as the price of a pack of
   * N units (`feed-pack.ts`). These three say what the pack is: N itself
   * (Google's `multipack`), and the pack as a count measure and its base
   * (`unit_pricing_measure` / `unit_pricing_base_measure`, `100ct`). Each is
   * empty — so the field is omitted — for an item whose price needs no pack.
   */
  'pack_quantity',
  'pack_unit_pricing_measure',
  'pack_unit_pricing_base_measure',
  'constant',
]);
export type FeedFieldSourceKind = z.infer<typeof feedFieldSourceKindSchema>;

/** Closed transform list — deliberately not an expression language (FR-067). */
export const feedFieldTransformSchema = z.enum([
  'none',
  'upper',
  'lower',
  'trim',
  'truncate',
  'strip_html',
  'absolute_url',
]);
export type FeedFieldTransform = z.infer<typeof feedFieldTransformSchema>;

export const feedRunStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'completed_with_warnings',
  'empty',
  'failed',
  'skipped',
  /**
   * Feature 160 (FR-029), owner ruling 2026-10-23 — the feed's pinned price
   * book did not apply at generation time, so the run withdrew the published
   * file instead of producing one: the public URL answers as for a feed that
   * has never been generated until a later run publishes. Not a failure —
   * FR-035/FR-038's "the previous file keeps serving" does not apply to it.
   * The run's `withdrawalReason` names why the book does not apply.
   */
  'withdrawn',
]);
export type FeedRunStatus = z.infer<typeof feedRunStatusSchema>;

/** `early`: started before the schedule because a product started or stopped being sellable (issue #439). */
export const feedRunTriggerSchema = z.enum(['manual', 'scheduled', 'early']);
export type FeedRunTrigger = z.infer<typeof feedRunTriggerSchema>;

/** Enumerated run-issue reasons (FR-054). Operator-facing labels come from i18n. */
export const feedRunIssueReasonSchema = z.enum([
  'missing_price',
  'missing_image',
  'private_image_asset',
  'missing_required_field',
  /**
   * Feature 174 — no longer emitted: a product's Global text satisfies every (channel, language),
   * so there is no language fallback to report. Kept because run issues recorded before 174 still
   * carry it and are read back through this schema (and labelled by the admin's run history).
   */
  'missing_translation',
  'unresolvable_link',
  'unmapped_provider_category',
  'stale_provider_category_mapping',
  'unsupported_product_type',
  'zero_tax_rate_on_gross_feed',
  /**
   * Issue #430 — the unit price has more than two significant places and the
   * template binds no `pack_quantity` field, so the price could only be
   * published rounded; the item is skipped instead.
   */
  'sub_cent_price_without_pack_field',
  /** Issue #430 — no pack of at most 10 000 units makes the price exact to the cent. */
  'sub_cent_price_beyond_pack_limit',
]);
export type FeedRunIssueReason = z.infer<typeof feedRunIssueReasonSchema>;

export const feedRunFailureCodeSchema = z.enum([
  'unbound_template_fields',
  'unknown_attribute',
  'channel_unavailable',
  /**
   * The template binds a required field to the platform `link` source, but the
   * feed's sales channel has no storefront origin — `sales_channels.storefront_url`
   * is empty and `STOREFRONT_BASE_URL` is unset. Without it every item loses its
   * link and is skipped, so the run names the setting instead of reporting the
   * symptom once per product.
   */
  'storefront_url_unconfigured',
  'language_unavailable',
  'skip_threshold_exceeded',
  'storage_unavailable',
  'worker_lost',
  'internal_error',
]);
export type FeedRunFailureCode = z.infer<typeof feedRunFailureCodeSchema>;

// ---------------------------------------------------------------------------
// (2) Scheduling primitives
// ---------------------------------------------------------------------------

/**
 * 5-field cron with minute granularity (FR-031): the **shape** of each field —
 * digits, `*`, `-`, `/` and `,`, numbers only, so month and day names
 * (`JAN`, `MON`) are not accepted. The runtime evaluation (next occurrence, DST)
 * is BullMQ's, via the `cron-parser` it already bundles — see research §R5.
 *
 * This is the schema a feed is **read** with, and it stays tolerant on purpose
 * (issue #3271): a feed stored before the bounds below were enforced on write
 * may hold a schedule that can never run, and it must still load, list and be
 * editable. A write takes {@link cronExpressionWriteSchema}, which also holds
 * every field to its range.
 */
const CRON_FIELD = String.raw`(\*|[0-9]+|\*\/[0-9]+|[0-9]+(-[0-9]+)?(\/[0-9]+)?)(,([0-9]+|[0-9]+-[0-9]+)(\/[0-9]+)?)*`;
const CRON_SHAPE = new RegExp(`^${CRON_FIELD}( ${CRON_FIELD}){4}$`);
const CRON_EXPRESSION_MAX_LENGTH = 64;
export const cronExpressionSchema = z
  .string()
  .trim()
  .regex(CRON_SHAPE, 'invalid_cron_expression')
  .max(CRON_EXPRESSION_MAX_LENGTH);

/**
 * The schedule a feed is **written** with (issue #3271): the shape above, and
 * a schedule the scheduler can run — every field in its range, every step 1 or
 * more, every range ascending, and a day that some chosen month has. Anything
 * else the scheduler refuses, or accepts and never runs.
 *
 * A refusal is one issue whose `message` is the English sentence naming the
 * field ("The hour must be between 0 and 23.") and whose `params` carry the
 * error code the API answers with, the {@link CronExpressionProblemCode} as
 * `token`, and the cron field as `cronField`; the admin translates the token.
 */
export const cronExpressionWriteSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const problem = cronExpressionProblem(value);
    if (problem === null) return;
    ctx.addIssue({
      code: 'custom',
      message: CRON_EXPRESSION_PROBLEM_MESSAGES[problem.code],
      params: {
        code: ERROR_CODES.PRODUCT_FEED_SCHEDULE_INVALID,
        token: problem.code,
        cronField: problem.field,
      },
    });
  });

/**
 * IANA timezone. Validated against the runtime's own tz database rather than a
 * hard-coded list, so it cannot drift from what the scheduler will accept.
 */
export const timezoneSchema = z
  .string()
  .max(64)
  .refine(
    (tz) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    },
    { message: 'invalid_timezone' },
  );

/** A feed's schedule as read: tolerant of one stored before issue #3271. */
export const feedScheduleSchema = z
  .object({
    cron: cronExpressionSchema,
    timezone: timezoneSchema,
  })
  .nullable();
export type FeedSchedule = z.infer<typeof feedScheduleSchema>;

/** A feed's schedule as written: one the scheduler can run (issue #3271). */
export const feedScheduleWriteSchema = z
  .object({
    cron: cronExpressionWriteSchema,
    timezone: timezoneSchema,
  })
  .nullable();

// ---------------------------------------------------------------------------
// (2b) Cron helpers shared by the backend and the admin
//
// These live here, next to `cronExpressionSchema`, rather than inside the
// backend module because both sides need exactly them and duplicating them
// would guarantee drift: the backend refuses an out-of-range expression at save
// time, and the admin renders the live plain-language echo under the *Custom*
// input from the same grammar (FR-031, ux-design §2.2).
//
// Nothing here evaluates cron. There is no `cron-parser` import — it is a
// transitive dependency of BullMQ and not resolvable from `backend/` under
// pnpm, and hand-rolled next-occurrence arithmetic is the classic way to break
// a scheduler across a DST transition. Next-occurrence is BullMQ's, read back
// from `getJobSchedulers()` (research §R5, §R5.5).
// ---------------------------------------------------------------------------

/** The five fields of a cron expression, in order. */
export type CronFieldName = 'minute' | 'hour' | 'dayOfMonth' | 'month' | 'dayOfWeek';

/** How a field is spelled inside a {@link CronExpressionProblemCode}. */
type CronFieldToken = 'minute' | 'hour' | 'day_of_month' | 'month' | 'weekday';

/**
 * Why a schedule can never run (issue #3271). `invalid_cron_expression` is not
 * five numeric fields; `<field>_out_of_range`, `<field>_step_below_one`,
 * `<field>_range_reversed` and `<field>_value_repeated` name the field that is
 * wrong; `date_never_occurs` is a day of the month that no chosen month has.
 *
 * The API answers it as `details.code` of `400 PRODUCT_FEED_SCHEDULE_INVALID`,
 * and the `product_feeds` bundle holds a sentence for each one at
 * `errors.PRODUCT_FEED_SCHEDULE_INVALID.<code>`.
 */
export type CronExpressionProblemCode =
  | 'invalid_cron_expression'
  | `${CronFieldToken}_out_of_range`
  | `${CronFieldToken}_step_below_one`
  | `${CronFieldToken}_range_reversed`
  | `${CronFieldToken}_value_repeated`
  | 'date_never_occurs';

export interface CronExpressionProblem {
  code: CronExpressionProblemCode;
  /** The field the problem is in; `null` when the expression is not five fields. */
  field: CronFieldName | null;
}

/** Inclusive value range of each cron field, in field order. */
const FIELD_RANGES: ReadonlyArray<{ name: CronFieldName; token: CronFieldToken; min: number; max: number }> = [
  { name: 'minute', token: 'minute', min: 0, max: 59 },
  { name: 'hour', token: 'hour', min: 0, max: 23 },
  { name: 'dayOfMonth', token: 'day_of_month', min: 1, max: 31 },
  { name: 'month', token: 'month', min: 1, max: 12 },
  // 0 and 7 both mean Sunday, which is why the ceiling is 7 and not 6.
  { name: 'dayOfWeek', token: 'weekday', min: 0, max: 7 },
];

/**
 * The English sentence for each problem: the `message` of a write's refusal,
 * and the text of `errors.PRODUCT_FEED_SCHEDULE_INVALID.<code>` in the
 * `product_feeds` English bundle, which a test holds equal to it.
 */
export const CRON_EXPRESSION_PROBLEM_MESSAGES: Readonly<Record<CronExpressionProblemCode, string>> = {
  invalid_cron_expression:
    'The schedule must be five numeric fields separated by spaces: minute, hour, day of month, month and day of week, such as "0 3 * * *".',
  minute_out_of_range: 'The minute must be between 0 and 59.',
  hour_out_of_range: 'The hour must be between 0 and 23.',
  day_of_month_out_of_range: 'The day of the month must be between 1 and 31.',
  month_out_of_range: 'The month must be between 1 and 12.',
  weekday_out_of_range: 'The day of the week must be between 0 and 7, where both 0 and 7 mean Sunday.',
  minute_step_below_one: 'A step after "/" in the minute must be 1 or more.',
  hour_step_below_one: 'A step after "/" in the hour must be 1 or more.',
  day_of_month_step_below_one: 'A step after "/" in the day of the month must be 1 or more.',
  month_step_below_one: 'A step after "/" in the month must be 1 or more.',
  weekday_step_below_one: 'A step after "/" in the day of the week must be 1 or more.',
  minute_range_reversed: 'A range in the minute must start at or below its end, such as 10-20 rather than 20-10.',
  hour_range_reversed: 'A range in the hour must start at or below its end, such as 8-18 rather than 18-8.',
  day_of_month_range_reversed:
    'A range in the day of the month must start at or below its end, such as 1-15 rather than 15-1.',
  month_range_reversed: 'A range in the month must start at or below its end, such as 3-9 rather than 9-3.',
  weekday_range_reversed: 'A range in the day of the week must start at or below its end, such as 1-5 rather than 5-1.',
  minute_value_repeated: 'The minute names the same value more than once, such as 0 in "0,0" or "*/15,0". Name each minute once.',
  hour_value_repeated: 'The hour names the same value more than once, such as 8 in "8,8" or "6-10,8". Name each hour once.',
  day_of_month_value_repeated:
    'The day of the month names the same day more than once, such as 3 in "1-5,3". Name each day once.',
  month_value_repeated: 'The month names the same month more than once, such as 2 in "2,2" or "1-3,2". Name each month once.',
  weekday_value_repeated:
    'The day of the week names the same day more than once. Both 0 and 7 mean Sunday, so "0,7" and "1-7,0" name it twice; a range such as "0-7" names each day once.',
  date_never_occurs:
    'None of the chosen months has this day of the month, so the schedule can never run. Choose an earlier day or another month.',
};

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

export interface SchedulePreset {
  id: string;
  cron: string;
}

/**
 * The presets the admin `Select` offers (ux-design §2.2 — "never make a
 * merchandiser write cron"). Short on purpose: a preset list long enough to
 * need scanning is a cron field with extra steps. Anything else is *Custom*.
 */
export const SCHEDULE_PRESETS: ReadonlyArray<SchedulePreset> = [
  { id: 'hourly', cron: '0 * * * *' },
  { id: 'every4Hours', cron: '0 */4 * * *' },
  { id: 'daily', cron: '0 3 * * *' },
];

/** The preset a cron expression corresponds to, or null when it is custom. */
export function presetForCron(cron: string): string | null {
  const normalized = cron.trim().replace(/\s+/g, ' ');
  return SCHEDULE_PRESETS.find((preset) => preset.cron === normalized)?.id ?? null;
}

/**
 * The point-and-click form of a schedule — the four shapes an operator can
 * assemble without knowing cron.
 *
 * Deliberately a small closed set. Cron can express far more, and the *Custom*
 * text input remains for anyone who needs it; what this type exists to do is
 * make the common cases reachable without teaching five positional fields.
 */
export type CronBuilderValue =
  | { frequency: 'hourly'; minute: number }
  | { frequency: 'daily'; hour: number; minute: number }
  | { frequency: 'weekly'; dayOfWeek: number; hour: number; minute: number }
  | { frequency: 'monthly'; dayOfMonth: number; hour: number; minute: number };

export type CronBuilderFrequency = CronBuilderValue['frequency'];

export const CRON_BUILDER_FREQUENCIES = [
  'hourly',
  'daily',
  'weekly',
  'monthly',
] as const satisfies readonly CronBuilderFrequency[];

/** The expression a builder selection stands for. Always valid by construction. */
export function cronFromBuilder(value: CronBuilderValue): string {
  switch (value.frequency) {
    case 'hourly':
      return `${value.minute} * * * *`;
    case 'daily':
      return `${value.minute} ${value.hour} * * *`;
    case 'weekly':
      return `${value.minute} ${value.hour} * * ${value.dayOfWeek}`;
    case 'monthly':
      return `${value.minute} ${value.hour} ${value.dayOfMonth} * *`;
  }
}

/** A plain integer field — no `*`, no list, no range, no step. */
function exactField(field: string): number | null {
  return /^\d+$/.test(field) ? Number(field) : null;
}

/**
 * The builder selection an expression corresponds to, or `null` when the
 * expression says something the four frequencies cannot.
 *
 * The `null` is the important half. `0 * /4 * * *` is a perfectly good schedule
 * that no frequency here describes; reporting it as "hourly" would show the
 * operator a dropdown they never chose and quadruple the run rate if they then
 * saved. Anything with a step, a list, a range, a fixed month, or both a
 * day-of-month and a day-of-week (which cron ORs together) is refused, and the
 * caller keeps the operator on the raw expression instead.
 */
export function builderFromCron(cron: string): CronBuilderValue | null {
  // Normalised before validating, not after: the grammar is anchored, so it
  // rejects the padding a text input routinely carries, and this is fed
  // straight from one.
  const normalized = cron.trim().replace(/\s+/g, ' ');
  if (!isValidCronExpression(normalized)) return null;
  const [minuteField, hourField, domField, monthField, dowField] = normalized.split(' ') as [
    string,
    string,
    string,
    string,
    string,
  ];

  // A schedule that fires every minute is not one of the offered frequencies.
  const minute = exactField(minuteField);
  if (minute === null) return null;
  if (monthField !== '*') return null;

  const hour = exactField(hourField);
  const dayOfMonth = exactField(domField);
  const dayOfWeek = exactField(dowField);

  const hasDom = domField !== '*';
  const hasDow = dowField !== '*';
  // Cron ORs these two, so a schedule constraining both is neither weekly nor
  // monthly — it is a union no single frequency names.
  if (hasDom && hasDow) return null;

  if (hourField === '*') {
    return hasDom || hasDow ? null : { frequency: 'hourly', minute };
  }
  if (hour === null) return null;

  if (hasDow) {
    return dayOfWeek === null ? null : { frequency: 'weekly', dayOfWeek, hour, minute };
  }
  if (hasDom) {
    return dayOfMonth === null ? null : { frequency: 'monthly', dayOfMonth, hour, minute };
  }
  return { frequency: 'daily', hour, minute };
}

export function isValidTimezone(timezone: string): boolean {
  return timezoneSchema.safeParse(timezone).success && timezone.trim() !== '';
}

/** Longest length of each month, January first; February in a leap year. */
const MONTH_LENGTHS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * Grammar (the contract's regex), field ranges, each value named once **and** a
 * date that exists. All of them, because a grammatically valid expression the
 * scheduler refuses, or one that can never fire, is the worse failure: the
 * operator sees a saved schedule and no runs.
 */
export function isValidCronExpression(expression: string): boolean {
  return cronExpressionProblem(expression) === null;
}

/**
 * The first reason `expression` can never run, or `null` when it can — the
 * one implementation behind {@link isValidCronExpression}, the write schema
 * and the admin's message under the field (issue #3271).
 *
 * Every field's range is checked first, in field order, then every field for
 * a value named twice, then the date, so the answer names the first field an
 * operator reads from the left. It agrees with what BullMQ 6's `cron-parser` 5
 * accepts and then finds a next run for: a differential test in
 * `product_feeds` holds the two to each other over every shape the regex
 * allows.
 */
export function cronExpressionProblem(expression: string): CronExpressionProblem | null {
  const trimmed = expression.trim();
  if (trimmed.length > CRON_EXPRESSION_MAX_LENGTH || !CRON_SHAPE.test(trimmed)) {
    return { code: 'invalid_cron_expression', field: null };
  }
  const fields = trimmed.split(' ');
  for (const [index, range] of FIELD_RANGES.entries()) {
    const problem = fieldProblem(fields[index]!, range);
    if (problem !== null) return { code: `${range.token}_${problem}`, field: range.name };
  }
  const values = fields.map((field, index) => fieldValues(field, index));
  values[2] = daysTheMonthsHave(values[2]!, values[3]!);
  for (const [index, range] of FIELD_RANGES.entries()) {
    const selected = values[index]!;
    if (new Set(selected).size !== selected.length) {
      return { code: `${range.token}_value_repeated`, field: range.name };
    }
  }
  if (!dateExists(values[2], values[3]!, fields[4]!)) {
    return { code: 'date_never_occurs', field: 'dayOfMonth' };
  }
  return null;
}

/**
 * Whether the date fields can ever match. A day that no chosen month has, such
 * as 30 February, never comes. The scheduler (`cron-parser` 5, through
 * BullMQ 6) holds the day of the month to that only when the day of week is
 * written `*`: any other day of week is an alternative ORed with it, so
 * `30 2 1` runs on the Mondays of February and `31 4 0-7` every day of April.
 */
function dateExists(days: readonly number[], months: readonly number[], weekdayField: string): boolean {
  if (weekdayField !== '*') return true;
  const longest = Math.max(...months.map((month) => MONTH_LENGTHS[month - 1]!));
  return Math.min(...days) <= longest;
}

/**
 * With a single month chosen, the scheduler drops the days that month lacks
 * before anything else looks at them, unless that would leave none — which is
 * why `30,30,1 2 *` names 1 February once and runs.
 */
function daysTheMonthsHave(days: number[], months: readonly number[]): number[] {
  if (months.length !== 1) return days;
  const kept = days.filter((day) => day <= MONTH_LENGTHS[months[0]! - 1]!);
  return kept.length > 0 ? kept : days;
}

/**
 * The values a field already checked by `fieldProblem` selects, term by term
 * and **without** merging the terms: the scheduler refuses a field in which
 * two terms select the same value, so a repeat must stay visible. The
 * expansion is the scheduler's own — `*` is the whole range and `a/n` runs
 * from `a` to its end; one term never repeats itself; in the day of week a
 * value named alone counts 7 as 0 (both are Sunday), and a range or step that
 * lands on 7 selects 0 as well. That makes `0,7` and `1-7,0` a repeat and
 * `0-7` not.
 */
function fieldValues(field: string, index: number): number[] {
  const range = FIELD_RANGES[index]!;
  const weekday = range.name === 'dayOfWeek';
  return field.split(',').flatMap((term) => {
    const [values, step] = term.split('/');
    if (values !== '*' && step === undefined && !values!.includes('-')) {
      const value = Number(values);
      return [weekday ? value % 7 : value];
    }
    const [first, last] = values === '*' ? [range.min, range.max] : values!.split('-').map(Number);
    const end = last ?? range.max;
    const every = Number(step ?? 1);
    const out: number[] = [];
    if (weekday && end % 7 === 0 && (end - first!) % every === 0) out.push(0);
    for (let value = first!; value <= end; value += every) {
      if (!out.includes(value)) out.push(value);
    }
    return out;
  });
}

/**
 * What is wrong with one field the regex already accepted, term by term:
 * a value outside the range, a range whose start is above its end, or a step
 * of 0. A step larger than the range is not wrong — `*\/90` selects the first
 * value, and the scheduler runs it.
 */
function fieldProblem(
  field: string,
  range: { min: number; max: number },
): 'out_of_range' | 'range_reversed' | 'step_below_one' | null {
  for (const term of field.split(',')) {
    // `*`, `a`, `a-b`, `*/n`, `a/n`, `a-b/n` — the grammar the contract accepts.
    const [values, step] = term.split('/');
    if (values !== '*' && values !== undefined) {
      const bounds = values.split('-').map(Number);
      if (bounds.some((value) => value < range.min || value > range.max)) return 'out_of_range';
      if (bounds.length === 2 && bounds[0]! > bounds[1]!) return 'range_reversed';
    }
    if (step !== undefined && Number(step) < 1) return 'step_below_one';
  }
  return null;
}

/**
 * The sentence rendered live under the *Custom* input (ux-design §2.2).
 *
 * Returns `null` for an invalid expression so the caller shows the sentence
 * for its {@link cronExpressionProblem} instead — an echo and an error must never be on
 * screen at once. For a valid expression it always returns *something*: the
 * shapes the presets produce get real prose, and anything else gets the
 * expression back verbatim. Echoing the input is honest; an empty line under a
 * valid expression reads like a rejection.
 */
export function describeCronExpression(expression: string): string | null {
  if (!isValidCronExpression(expression)) return null;
  const normalized = expression.trim().replace(/\s+/g, ' ');
  const [minute, hour, dayOfMonth, month, dayOfWeek] = normalized.split(' ') as [
    string,
    string,
    string,
    string,
    string,
  ];

  const everyDay = dayOfMonth === '*' && month === '*';
  const dayClause = describeDayOfWeek(dayOfWeek);

  const everyNMinutes = /^\*\/(\d+)$/.exec(minute);
  if (everyNMinutes && hour === '*' && everyDay && dayClause === null) {
    return `Every ${everyNMinutes[1]} minutes`;
  }

  const everyNHours = /^\*\/(\d+)$/.exec(hour);
  if (everyNHours && /^\d+$/.test(minute) && everyDay && dayClause === null) {
    return `Every ${everyNHours[1]} hours, at minute ${Number(minute)}`;
  }

  if (hour === '*' && /^\d+$/.test(minute) && everyDay && dayClause === null) {
    return `Every hour, at minute ${Number(minute)}`;
  }

  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && everyDay) {
    const at = `${pad(Number(hour))}:${pad(Number(minute))}`;
    return dayClause === null ? `Every day at ${at}` : `At ${at}, ${dayClause}`;
  }

  return normalized;
}

/** `null` means "every day", which the callers phrase themselves. */
function describeDayOfWeek(field: string): string | null {
  if (field === '*') return null;
  const range = /^(\d)-(\d)$/.exec(field);
  if (range) {
    return `${DAY_NAMES[Number(range[1])]} to ${DAY_NAMES[Number(range[2])]}`;
  }
  if (/^\d$/.test(field)) return `on ${DAY_NAMES[Number(field)]}`;
  // A list (`1,3,5`) has no short natural phrasing that stays unambiguous, so
  // the caller falls back to echoing the whole expression.
  return field;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// (3) Product-selection rule AST
//
// Same node shape as the promotion rule AST (`all | condition | group`, depth
// <= 5) but over a PRODUCT field catalogue. Deliberately a separate schema:
// reusing `promotionRuleSchema` would offer `cartTotal` / `paymentMethod` as
// product filters, which is meaningless to the operator and unenforceable
// server-side. See research §R9.
// ---------------------------------------------------------------------------

export const productSelectionOpSchema = z.enum([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'in',
  'notIn',
  'contains',
  'startsWith',
  'isSet',
  'isNotSet',
]);
export type ProductSelectionOp = z.infer<typeof productSelectionOpSchema>;

/** Built-in, product-context fields the criteria builder offers (FR-025). */
export const productSelectionBuiltinFieldSchema = z.enum([
  'category',
  'productType',
  'status',
  'stockState',
  'price',
  'brand',
  'createdAt',
  'updatedAt',
]);
export type ProductSelectionBuiltinField = z.infer<typeof productSelectionBuiltinFieldSchema>;

const definitionKeyRe = /^[a-z][a-z0-9_]{0,63}$/;

export const productSelectionFieldSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('builtin'), key: productSelectionBuiltinFieldSchema }),
  z.object({
    kind: z.literal('attribute'),
    attributeKey: z.string().regex(definitionKeyRe, 'invalid_attribute_key'),
  }),
  z.object({
    kind: z.literal('customField'),
    fieldKey: z.string().regex(definitionKeyRe, 'invalid_custom_field_key'),
  }),
]);
export type ProductSelectionField = z.infer<typeof productSelectionFieldSchema>;

export const productSelectionValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type ProductSelectionValue = z.infer<typeof productSelectionValueSchema>;

export type ProductSelectionAll = { kind: 'all' };
export type ProductSelectionCondition = {
  kind: 'condition';
  field: ProductSelectionField;
  op: ProductSelectionOp;
  values: ProductSelectionValue[];
};
export type ProductSelectionGroup = {
  kind: 'group';
  op: 'AND' | 'OR';
  children: ProductSelectionRule[];
};
export type ProductSelectionRule =
  | ProductSelectionAll
  | ProductSelectionCondition
  | ProductSelectionGroup;

const productSelectionNodeSchema: z.ZodType<ProductSelectionRule> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('all') }),
    z.object({
      kind: z.literal('condition'),
      field: productSelectionFieldSchema,
      op: productSelectionOpSchema,
      values: z.array(productSelectionValueSchema).max(1000),
    }),
    z.object({
      kind: z.literal('group'),
      op: z.enum(['AND', 'OR']),
      children: z.array(productSelectionNodeSchema).min(1).max(20),
    }),
  ]),
);

export function productSelectionDepth(node: ProductSelectionRule): number {
  if (node.kind !== 'group') return 0;
  return 1 + Math.max(0, ...node.children.map(productSelectionDepth));
}

/** `{ kind: 'all' }` is the canonical "whole channel catalogue" (FR-024). */
export const productSelectionRuleSchema = productSelectionNodeSchema.refine(
  (node) => productSelectionDepth(node) <= 5,
  { message: 'rule_depth_exceeds_5' },
);

// ---------------------------------------------------------------------------
// (4) Feed Template
// ---------------------------------------------------------------------------

export const feedTemplateFieldSchema = z.object({
  id: uuidSchema,
  outputName: z.string().min(1).max(128),
  sourceKind: feedFieldSourceKindSchema,
  sourceKey: z.string().max(128).nullable(),
  constantValue: z.string().max(2048).nullable(),
  fallbackValue: z.string().max(2048).nullable(),
  providerRequired: z.boolean(),
  transform: feedFieldTransformSchema.nullable(),
  transformArg: z.string().max(64).nullable(),
  sortOrder: z.number().int().nonnegative(),
  /**
   * Optional translation key for the one-sentence "gloss" the editor shows under
   * the output name (ux-design §3.3, SC-013). Resolved in the `product_feeds`
   * i18n namespace, so it ships in `en` + `pl` like every other operator string.
   *
   * Only the predefined templates set it — the platform explains `availability`
   * and `gtin`, and must NOT invent meaning for an operator's own field name.
   * A duplicate of a system template inherits it, which is the common path into
   * the editor.
   */
  helpKey: z.string().max(128).nullable(),
  /** True when an import could not resolve `sourceKey` locally (FR-015). Blocks generation (FR-016). */
  unbound: z.boolean(),
});
export type FeedTemplateField = z.infer<typeof feedTemplateFieldSchema>;

const feedTemplateFieldWriteObject = z.object({
  outputName: z.string().trim().min(1).max(128),
  sourceKind: feedFieldSourceKindSchema,
  sourceKey: z.string().max(128).nullable().optional(),
  constantValue: z.string().max(2048).nullable().optional(),
  fallbackValue: z.string().max(2048).nullable().optional(),
  providerRequired: z.boolean().optional(),
  transform: feedFieldTransformSchema.nullable().optional(),
  transformArg: z.string().max(64).nullable().optional(),
  sortOrder: z.number().int().nonnegative(),
  helpKey: z.string().max(128).nullable().optional(),
});

/** Cross-field rules that FR-009 requires to be refused at save time. */
export const feedTemplateFieldWriteSchema = feedTemplateFieldWriteObject
  .refine((f) => (f.sourceKind === 'constant') === (f.constantValue != null), {
    message: 'constant_value_required_for_constant_source',
    path: ['constantValue'],
  })
  .refine(
    (f) => !['attribute', 'custom_field'].includes(f.sourceKind) || (f.sourceKey ?? '') !== '',
    { message: 'source_key_required', path: ['sourceKey'] },
  );
export type FeedTemplateFieldWrite = z.infer<typeof feedTemplateFieldWriteSchema>;

export const feedTemplateSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable(),
  providerCode: feedProviderCodeSchema,
  outputFormat: feedOutputFormatSchema,
  itemGranularity: feedItemGranularitySchema,
  taxonomyProviderCode: taxonomyProviderCodeSchema.nullable(),
  /** Predefined templates are read-only; the admin offers duplication instead (FR-008). */
  isSystem: z.boolean(),
  systemCode: z.string().max(32).nullable(),
  fields: z.array(feedTemplateFieldSchema),
  /** Number of feeds referencing this template — drives the delete refusal message (FR-010). */
  usedByFeedCount: z.number().int().nonnegative(),
  /**
   * The length of `fields`. Every template reply answers it; the list, which
   * carries no `fields`, shows it as the field count (issue #599).
   */
  fieldCount: z.number().int().nonnegative().optional(),
  version: z.number().int().positive(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type FeedTemplate = z.infer<typeof feedTemplateSchema>;

export const createFeedTemplateRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  providerCode: feedProviderCodeSchema.default('custom'),
  outputFormat: feedOutputFormatSchema.default('xml'),
  itemGranularity: feedItemGranularitySchema.default('product'),
  taxonomyProviderCode: taxonomyProviderCodeSchema.nullable().optional(),
  fields: z.array(feedTemplateFieldWriteSchema).max(200).default([]),
});
export type CreateFeedTemplateRequest = z.infer<typeof createFeedTemplateRequestSchema>;

/**
 * Full replacement of the field list — the structure editor saves the whole
 * ordered list, so reordering, renaming, adding and removing are one atomic,
 * single-audit-entry operation rather than a burst of per-field PATCHes.
 *
 * The four defaulted keys are re-declared without their defaults for the same
 * reason `updateProductFeedRequestSchema` does: `z.object().partial()` makes a
 * key optional but does **not** remove its `.default()`. A save that only
 * renamed a template would otherwise arrive carrying `providerCode: 'custom'`,
 * `outputFormat: 'xml'`, `itemGranularity: 'product'` and an empty `fields`
 * array — silently rewriting a Google per-variant XML template into a custom
 * per-product one, and emptying its field list.
 */
export const updateFeedTemplateRequestSchema = createFeedTemplateRequestSchema
  .omit({
    providerCode: true,
    outputFormat: true,
    itemGranularity: true,
    fields: true,
  })
  .partial()
  .extend({
    providerCode: feedProviderCodeSchema.optional(),
    outputFormat: feedOutputFormatSchema.optional(),
    itemGranularity: feedItemGranularitySchema.optional(),
    fields: z.array(feedTemplateFieldWriteSchema).max(200).optional(),
  });
export type UpdateFeedTemplateRequest = z.infer<typeof updateFeedTemplateRequestSchema>;

export const duplicateFeedTemplateRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
});
export type DuplicateFeedTemplateRequest = z.infer<typeof duplicateFeedTemplateRequestSchema>;

export const feedTemplateResponseSchema = dataEnvelope(feedTemplateSchema);
export type FeedTemplateResponse = z.infer<typeof feedTemplateResponseSchema>;

/**
 * `GET /api/v1/admin/feed-templates` — every template, without its field list.
 *
 * `pagination` is optional: the route answers the whole list in one page and has
 * never sent it (issue #599). The rows are `feedTemplateSchema` minus `fields`.
 */
export const feedTemplateListResponseSchema = collectionEnvelope(
  feedTemplateSchema.omit({ fields: true }),
).extend({ pagination: paginationSchema.optional() });
export type FeedTemplateListResponse = z.infer<typeof feedTemplateListResponseSchema>;

/**
 * FR-074 — a save that removes a provider-required field. Refused with a `409`
 * carrying these until the operator acknowledges them, then answered beside the
 * saved template.
 */
export const feedTemplateSaveWarningSchema = z.object({
  code: z.literal('provider_required_field_removed'),
  outputName: z.string(),
});
export type FeedTemplateSaveWarning = z.infer<typeof feedTemplateSaveWarningSchema>;

/** `PUT /api/v1/admin/feed-templates/:id` — the saved template and the warnings the save acknowledged (issue #599). */
export const feedTemplateUpdateResponseSchema = feedTemplateResponseSchema.extend({
  warnings: z.array(feedTemplateSaveWarningSchema),
});
export type FeedTemplateUpdateResponse = z.infer<typeof feedTemplateUpdateResponseSchema>;

// ---------------------------------------------------------------------------
// (4b) Guided binding catalogue (FR-070)
//
// The editor's source picker renders EXACTLY this. It is a server-built list of
// what exists on THIS installation, which is what lets the operator choose a
// source instead of typing an internal key, a column name or a path.
// ---------------------------------------------------------------------------

/** Why a group exists, so the editor can order and head the picker's sections. */
export const feedFieldSourceGroupKindSchema = z.enum([
  'product_property',
  'price_and_stock',
  'attribute',
  'custom_field',
  'computed',
  'constant',
]);
export type FeedFieldSourceGroupKind = z.infer<typeof feedFieldSourceGroupKindSchema>;

export const feedFieldSourceSchema = z.object({
  sourceKind: feedFieldSourceKindSchema,
  /** Set only for `attribute` / `custom_field`; the definition key, never a uuid. */
  sourceKey: z.string().max(128).nullable().default(null),
  /** Platform-owned sources are labelled from the module bundle… */
  labelKey: z.string().max(128).nullable().default(null),
  /** …operator-owned ones carry the definition's own label, already localized. */
  label: z.string().max(200).nullable().default(null),
  description: z.string().max(500).nullable().default(null),
  /** Definition value type, so the editor can hint at what a binding will produce. */
  valueType: z.string().max(32).nullable().default(null),
  /**
   * True for `provider_category`: a template declaring no taxonomy must not
   * offer it (FR-082). The editor renders it disabled WITH the reason rather
   * than hiding it, so the operator learns the rule instead of wondering.
   */
  requiresTaxonomy: z.boolean().default(false),
  /**
   * Some sources cannot be expressed in every output format (repeated values in
   * a single CSV column). Carried per source so the editor explains rather than
   * filters (ux-design §3.2).
   */
  unsupportedInFormats: z.array(feedOutputFormatSchema).default([]),
});
export type FeedFieldSource = z.infer<typeof feedFieldSourceSchema>;

export const feedFieldSourceCatalogueSchema = z.object({
  groups: z.array(
    z.object({
      kind: feedFieldSourceGroupKindSchema,
      sources: z.array(feedFieldSourceSchema),
    }),
  ),
});
export type FeedFieldSourceCatalogue = z.infer<typeof feedFieldSourceCatalogueSchema>;

export const feedFieldSourceCatalogueResponseSchema = dataEnvelope(feedFieldSourceCatalogueSchema);

// ---------------------------------------------------------------------------
// (5) Draft evaluation — template preview and selection match count
//
// BOTH endpoints evaluate an UNSAVED, in-editor body. Resolving a preview by a
// persisted template id would force the operator to save broken intermediate
// states just to see a value, which puts SC-013 ("a working template in under
// 15 minutes, unaided") out of reach. The draft is the input; a persisted
// record is at most an optional base. Both are strictly side-effect-free: no
// run row, no issue row, no artefact, no audit entry.
// ---------------------------------------------------------------------------

/** The template exactly as it stands on screen — no id, possibly invalid. */
export const feedTemplateDraftSchema = z.object({
  providerCode: feedProviderCodeSchema,
  outputFormat: feedOutputFormatSchema,
  itemGranularity: feedItemGranularitySchema,
  taxonomyProviderCode: taxonomyProviderCodeSchema.nullable(),
  fields: z.array(feedTemplateFieldWriteSchema).max(200),
});
export type FeedTemplateDraft = z.infer<typeof feedTemplateDraftSchema>;

/** The resolution context. Every part is optional; the server fills the rest. */
export const feedPreviewContextSchema = z.object({
  /** Prefill everything from an existing feed (the editor's default when one exists). */
  productFeedId: uuidSchema.optional(),
  salesChannelId: uuidSchema.optional(),
  languageCode: z.string().max(12).optional(),
  currencyCode: z.string().length(3).optional(),
  priceListId: uuidSchema.nullable().optional(),
  pricePresentation: feedPricePresentationSchema.optional(),
  taxCountry: z.string().length(2).optional(),
});
export type FeedPreviewContext = z.infer<typeof feedPreviewContextSchema>;

export const feedTemplatePreviewRequestSchema = z.object({
  /**
   * Optional persisted template the draft was derived from. Used ONLY to
   * inherit settings the draft omits and to resolve `helpKey`s; the draft's
   * own values always win. Absent for a never-saved template.
   */
  baseTemplateId: uuidSchema.optional(),
  draft: feedTemplateDraftSchema,
  context: feedPreviewContextSchema.default({}),
  /** The sample product (and optionally variant) the operator picked. */
  productId: uuidSchema,
  variantId: uuidSchema.optional(),
});
export type FeedTemplatePreviewRequest = z.infer<typeof feedTemplatePreviewRequestSchema>;

export const feedTemplatePreviewFieldSchema = z.object({
  outputName: z.string(),
  /** Null means the field would be absent from the emitted item. */
  value: z.string().nullable(),
  /** How the value was obtained, so the operator can see a fallback doing the work. */
  resolvedFrom: z.enum(['source', 'fallback', 'omitted']),
  /** Set when this field alone would cause the item to be skipped (FR-072). */
  wouldSkipItem: z.boolean(),
  issueReason: feedRunIssueReasonSchema.nullable(),
  /**
   * A draft may reference an attribute or custom field that does not exist —
   * the operator is mid-edit, or imported a template (FR-015). The preview
   * reports it as a field-level fact; it is never a request failure.
   */
  unbound: z.boolean(),
  /** Gloss key for this field, from the draft or inherited from `baseTemplateId`. */
  helpKey: z.string().nullable(),
});

export const feedTemplatePreviewResponseSchema = dataEnvelope(
  z.object({
    fields: z.array(feedTemplatePreviewFieldSchema),
    wouldEmitItem: z.boolean(),
    /** Populates the verdict banner: why this product would be left out. */
    skipReason: feedRunIssueReasonSchema.nullable(),
    /** The serialized item exactly as it would appear in the file. */
    renderedItem: z.string(),
    /** The context actually used, after server-side defaulting — the editor shows it. */
    resolvedContext: z.object({
      salesChannelId: uuidSchema,
      languageCode: z.string(),
      currencyCode: z.string(),
      priceListId: uuidSchema.nullable(),
      pricePresentation: feedPricePresentationSchema,
      taxCountry: z.string().nullable(),
    }),
  }),
);

// ---------------------------------------------------------------------------
// (6) Product Feed
// ---------------------------------------------------------------------------

export const productFeedTokenSchema = z.object({
  /** Non-secret display fragment. */
  prefix: z.string().max(12).nullable(),
  rotatedAt: isoDateTimeSchema.nullable(),
  revokedAt: isoDateTimeSchema.nullable(),
  /**
   * Fully-qualified public URL, or null when revoked (FR-047).
   *
   * Carries the working link when {@link urlIsLive} is true. When it is false
   * the token predates recoverable storage (or this deployment has no
   * encryption key) and the URL is a masked, non-working display form.
   *
   * The masked form is also what an administrator whose product visibility is
   * restricted gets while `product_visibility_rules` is on (spec 202 FR-105),
   * whatever the token: the link itself keeps serving.
   */
  url: z.string().url().nullable(),
  /**
   * Whether `url` is the real link rather than the masked form. Always false for
   * an administrator whose product visibility is restricted (spec 202 FR-105).
   */
  urlIsLive: z.boolean(),
});

export const productFeedRunSummarySchema = z.object({
  id: uuidSchema,
  status: feedRunStatusSchema,
  trigger: feedRunTriggerSchema,
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  /**
   * The run's recorded counts. `null` only when withheld: for an administrator
   * whose product visibility is restricted, while `product_visibility_rules` is
   * on (spec 202 FR-109), and then `countsWithheld` is `true`.
   */
  emittedCount: z.number().int().nonnegative().nullable(),
  skippedCount: z.number().int().nonnegative().nullable(),
  warningCount: z.number().int().nonnegative().nullable(),
  failureCode: feedRunFailureCodeSchema.nullable(),
  /** Set on a `withdrawn` run only: why the pinned price book did not apply. */
  withdrawalReason: pinnedPriceBookUnpublishableReasonSchema.nullable(),
  /**
   * Spec 202 FR-109 (D31) — present, and `true`, only when the counts are
   * withheld from the caller; absent for everyone else.
   */
  countsWithheld: z.literal(true).optional(),
});
export type ProductFeedRunSummary = z.infer<typeof productFeedRunSummarySchema>;

/** A change that waits for the feed's next run (issue #439). */
export const productFeedWaitingChangeSchema = z.object({
  /** When the first change no run has picked up yet was recorded. */
  since: isoDateTimeSchema,
  /** The earliest time of the run that brings it. */
  runsAt: isoDateTimeSchema,
  /** `scheduled` when the feed's own schedule comes before an early run could. */
  by: z.enum(['early', 'scheduled']),
});
export type ProductFeedWaitingChange = z.infer<typeof productFeedWaitingChangeSchema>;

export const productFeedSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1).max(200),
  slug: z.string().min(1).max(160),
  feedTemplateId: uuidSchema,
  feedTemplateName: z.string(),
  salesChannelId: uuidSchema,
  salesChannelCode: z.string(),
  languageCode: z.string().max(12),
  currencyCode: z.string().length(3),
  priceListId: uuidSchema.nullable(),
  pricePresentation: feedPricePresentationSchema,
  taxCountry: z.string().length(2).nullable(),
  selectionRule: productSelectionRuleSchema,
  schedule: feedScheduleSchema,
  enabled: z.boolean(),
  /**
   * Issue #439 — generate the feed before its schedule when a product in its
   * channel starts or stops being sellable. A change of category, attribute,
   * price or stock waits for the schedule.
   */
  earlyRunOnChange: z.boolean(),
  /** `null` when nothing waits, and always while `earlyRunOnChange` is off or the feed is disabled. */
  waitingChange: productFeedWaitingChangeSchema.nullable(),
  token: productFeedTokenSchema,
  lastRun: productFeedRunSummarySchema.nullable(),
  nextRunAt: isoDateTimeSchema.nullable(),
  publishedArtefactId: uuidSchema.nullable(),
  /** `null` with no published file, and when withheld (`countsWithheld`, spec 202 FR-109). */
  publishedItemCount: z.number().int().nonnegative().nullable(),
  publishedAt: isoDateTimeSchema.nullable(),
  /** True while a run holds the claim — the admin disables "Generate" on it (FR-033). */
  isRunning: z.boolean(),
  /** Set when the rolling average run duration exceeds half the schedule interval. */
  scheduleTooTightWarning: z.boolean(),
  /**
   * Feature 160 (FR-029, owner ruling 2026-10-23) — why the pinned price book
   * publishes no prices now; `null` for an unpinned feed and for a pinned book
   * that publishes. A run of such a feed gets no prices from the book.
   */
  pinnedPriceBookWarning: pinnedPriceBookUnpublishableReasonSchema.nullable(),
  version: z.number().int().positive(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  /**
   * Spec 202 FR-109 (D31) — present, and `true`, only when the recorded counts
   * (`publishedItemCount`, `lastRun`'s counts) are withheld from the caller.
   */
  countsWithheld: z.literal(true).optional(),
});
export type ProductFeed = z.infer<typeof productFeedSchema>;

const productFeedWriteObject = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'invalid_slug')
    .max(160),
  feedTemplateId: uuidSchema,
  salesChannelId: uuidSchema,
  languageCode: z.string().min(2).max(12),
  currencyCode: z.string().length(3),
  priceListId: uuidSchema.nullable().optional(),
  pricePresentation: feedPricePresentationSchema.default('gross'),
  taxCountry: z.string().length(2).nullable().optional(),
  selectionRule: productSelectionRuleSchema.default({ kind: 'all' }),
  schedule: feedScheduleWriteSchema.default(null),
  enabled: z.boolean().default(true),
  earlyRunOnChange: z.boolean().default(false),
});

export const createProductFeedRequestSchema = productFeedWriteObject.refine(
  (f) => f.pricePresentation !== 'gross' || (f.taxCountry ?? '') !== '',
  { message: 'tax_country_required_for_gross_prices', path: ['taxCountry'] },
);
export type CreateProductFeedRequest = z.infer<typeof createProductFeedRequestSchema>;

/**
 * A PATCH carries only what the operator changed.
 *
 * The defaulted keys are re-declared without their defaults on purpose:
 * `z.object().partial()` makes a key optional but does **not** remove its
 * `.default()`, so a plain `.partial()` would inject `pricePresentation:
 * 'gross'`, `selectionRule: {kind:'all'}`, `schedule: null`, `enabled: true`
 * and `earlyRunOnChange: false` into every PATCH body. Renaming a feed would then silently flip it to gross
 * prices (and fail cross-field validation for want of a `taxCountry`), reset
 * its criteria and drop its schedule.
 */
export const updateProductFeedRequestSchema = productFeedWriteObject
  .omit({
    pricePresentation: true,
    selectionRule: true,
    schedule: true,
    enabled: true,
    earlyRunOnChange: true,
  })
  .partial()
  .extend({
    pricePresentation: feedPricePresentationSchema.optional(),
    selectionRule: productSelectionRuleSchema.optional(),
    schedule: feedScheduleWriteSchema.optional(),
    enabled: z.boolean().optional(),
    earlyRunOnChange: z.boolean().optional(),
  });
export type UpdateProductFeedRequest = z.infer<typeof updateProductFeedRequestSchema>;

export const duplicateProductFeedRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(160),
  languageCode: z.string().min(2).max(12).optional(),
  currencyCode: z.string().length(3).optional(),
});
export type DuplicateProductFeedRequest = z.infer<typeof duplicateProductFeedRequestSchema>;

export const productFeedResponseSchema = dataEnvelope(productFeedSchema);
export const productFeedListResponseSchema = collectionEnvelope(productFeedSchema);

/**
 * Issue #414 — one price book a feed's settings offer to pin the feed to
 * (`GET /api/v1/admin/product-feeds/:id/price-book-options`): every book in the
 * feed's currency, plus the book the feed is pinned to whatever its currency.
 * `unpublishableReason` is why the book would publish no prices for this feed
 * now (feature 160 FR-029, owner ruling 2026-10-23), `null` when it would.
 */
export const productFeedPriceBookOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  /** The currency's base book. */
  isBase: z.boolean(),
  unpublishableReason: pinnedPriceBookUnpublishableReasonSchema.nullable(),
});
export type ProductFeedPriceBookOption = z.infer<typeof productFeedPriceBookOptionSchema>;
export const productFeedPriceBookOptionsResponseSchema = dataEnvelope(z.array(productFeedPriceBookOptionSchema));

/** Returned exactly once, on create and on rotate. Never re-readable (FR-047). */
export const productFeedTokenIssuedResponseSchema = dataEnvelope(
  z.object({
    token: z.string(),
    url: z.string().url(),
    prefix: z.string(),
    rotatedAt: isoDateTimeSchema,
  }),
);

/**
 * Match count for a criteria set **before saving** (FR-028).
 *
 * Draft-shaped by construction: it takes a channel and a rule, never a feed id,
 * so the count works on `/product-feeds/new` where no feed exists yet and on an
 * edited-but-unsaved criteria panel. Side-effect-free.
 */
export const productSelectionPreviewRequestSchema = z.object({
  salesChannelId: uuidSchema,
  selectionRule: productSelectionRuleSchema,
});
export const productSelectionPreviewResponseSchema = dataEnvelope(
  z.object({
    matchedCount: z.number().int().nonnegative(),
    /** A handful of matched products so the operator can sanity-check the rule. */
    sample: z.array(z.object({ id: uuidSchema, sku: z.string(), name: z.string() })).max(10),
  }),
);

// ---------------------------------------------------------------------------
// (7) Runs, issues, artefacts
// ---------------------------------------------------------------------------

export const feedRunIssueSchema = z.object({
  id: uuidSchema,
  severity: z.enum(['skip', 'warning']),
  reason: feedRunIssueReasonSchema,
  productId: uuidSchema.nullable(),
  variantId: uuidSchema.nullable(),
  sku: z.string().max(255).nullable(),
  outputName: z.string().max(128).nullable(),
  detail: z.string().max(255).nullable(),
});
export type FeedRunIssue = z.infer<typeof feedRunIssueSchema>;

export const feedRunSchema = productFeedRunSummarySchema.extend({
  productFeedId: uuidSchema,
  triggeredByAdminUserId: uuidSchema.nullable(),
  /** `null` only when withheld (`countsWithheld`, spec 202 FR-109). */
  consideredCount: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  /** Also `null` when withheld and the failure is `skip_threshold_exceeded`, whose text states counts. */
  failureDetail: z.string().nullable(),
  skipReason: z.enum(['already_running', 'feed_disabled']).nullable(),
  /** `null` only when withheld (`countsWithheld`, spec 202 FR-109). */
  issueOverflow: z.boolean().nullable(),
  artefact: z
    .object({
      id: uuidSchema,
      /** `byteSize` and `itemCount` are `null` only when withheld (spec 202 FR-109). */
      byteSize: z.number().int().nonnegative().nullable(),
      itemCount: z.number().int().nonnegative().nullable(),
      contentType: z.string(),
      producedAt: isoDateTimeSchema,
      isPublished: z.boolean(),
    })
    .nullable(),
  createdAt: isoDateTimeSchema,
});
export type FeedRun = z.infer<typeof feedRunSchema>;

export const feedRunResponseSchema = dataEnvelope(feedRunSchema);
export const feedRunListResponseSchema = collectionEnvelope(feedRunSchema);
export const feedRunIssueListResponseSchema = collectionEnvelope(feedRunIssueSchema);
export type FeedRunIssueListResponse = z.infer<typeof feedRunIssueListResponseSchema>;

export const feedRunListQuerySchema = listQuerySchema.extend({
  status: feedRunStatusSchema.optional(),
});

/** Accepted-and-enqueued acknowledgement; the work never runs inline (FR-032). */
export const startFeedRunResponseSchema = dataEnvelope(
  z.object({
    runId: uuidSchema,
    status: z.literal('queued'),
  }),
);

// ---------------------------------------------------------------------------
// (8) Provider taxonomies and category mappings
// ---------------------------------------------------------------------------

export const feedTaxonomySchema = z.object({
  providerCode: taxonomyProviderCodeSchema,
  revision: z.string().max(32),
  nodeCount: z.number().int().nonnegative(),
  installedAt: isoDateTimeSchema,
});
export type FeedTaxonomy = z.infer<typeof feedTaxonomySchema>;

export const feedTaxonomyNodeSchema = z.object({
  externalId: z.string().max(32),
  parentExternalId: z.string().max(32).nullable(),
  label: z.string(),
  fullPath: z.string(),
  depth: z.number().int().nonnegative(),
});
export type FeedTaxonomyNode = z.infer<typeof feedTaxonomyNodeSchema>;

export const feedTaxonomyNodeSearchQuerySchema = listQuerySchema.extend({
  providerCode: taxonomyProviderCodeSchema,
  /** Free-text over the localized full path. */
  q: z.string().trim().min(1).max(200).optional(),
  /** Label language; defaults to the administrator's admin language. */
  lang: z.string().min(2).max(12).optional(),
});

export const feedTaxonomyMappingSchema = z.object({
  categoryId: uuidSchema,
  categoryName: z.string(),
  categoryDepth: z.number().int().nonnegative(),
  /** Null when neither this category nor any ancestor is mapped (FR-080). */
  nodeExternalId: z.string().max(32).nullable(),
  nodeFullPath: z.string().nullable(),
  /** Where the value came from — 'explicit' | 'inherited' | 'none' (FR-080). */
  origin: z.enum(['explicit', 'inherited', 'none']),
  /** For 'inherited', the ancestor the value came from. */
  inheritedFromCategoryId: uuidSchema.nullable(),
  inheritedFromCategoryName: z.string().nullable(),
  /** The mapped node vanished in the installed revision; kept, flagged (FR-085). */
  stale: z.boolean(),
});
export type FeedTaxonomyMapping = z.infer<typeof feedTaxonomyMappingSchema>;

export const setFeedTaxonomyMappingRequestSchema = z.object({
  providerCode: taxonomyProviderCodeSchema,
  categoryId: uuidSchema,
  /** Null clears the explicit mapping so the category inherits again. */
  nodeExternalId: z.string().max(32).nullable(),
});
export type SetFeedTaxonomyMappingRequest = z.infer<typeof setFeedTaxonomyMappingRequestSchema>;

export const feedTaxonomyMappingListResponseSchema = collectionEnvelope(feedTaxonomyMappingSchema);

/** Coverage summary shown above the mapping surface (FR-079). */
export const feedTaxonomyCoverageResponseSchema = dataEnvelope(
  z.object({
    providerCode: taxonomyProviderCodeSchema,
    revision: z.string(),
    totalCategories: z.number().int().nonnegative(),
    explicitlyMapped: z.number().int().nonnegative(),
    coveredByInheritance: z.number().int().nonnegative(),
    uncovered: z.number().int().nonnegative(),
    staleMappings: z.number().int().nonnegative(),
  }),
);

// ---------------------------------------------------------------------------
// (8b) Taxonomy revision refresh (FR-086 – FR-099)
//
// The invariant every shape below serves: a check may only ADD an inactive
// revision. Only `promote` changes what a feed emits — which is why there is a
// `promote` request schema and no `activate` flag anywhere else.
//
// `feedTaxonomySchema` above is deliberately left alone: the richer revision
// shape is additive, so no already-shipped response changes.
// ---------------------------------------------------------------------------

/** Where a revision came from (FR-078). Both kinds are the same object to the operator. */
export const feedTaxonomyRevisionSourceSchema = z.enum(['bundled', 'fetched']);
export type FeedTaxonomyRevisionSource = z.infer<typeof feedTaxonomyRevisionSourceSchema>;

/**
 * Advisory markers rendered on the revisions list. `shrink` = the node count
 * collapsed against the revision in force; the revision is still installed,
 * because a valid smaller taxonomy is the provider's decision to make and the
 * impact preview is where it becomes visible (research §R22).
 */
export const feedTaxonomyRevisionFlagSchema = z.enum(['shrink']);
export type FeedTaxonomyRevisionFlag = z.infer<typeof feedTaxonomyRevisionFlagSchema>;

export const feedTaxonomyRevisionSchema = z.object({
  id: uuidSchema,
  providerCode: taxonomyProviderCodeSchema,
  /** Google: its own published label. Meta: `YYYY-MM-DD-<hash8>` (FR-088). */
  revision: z.string().max(32),
  /** The single selector of the revision in force. A fetched revision lands `false` (FR-086). */
  isCurrent: z.boolean(),
  nodeCount: z.number().int().nonnegative(),
  source: feedTaxonomyRevisionSourceSchema,
  /** Per-language source URL map; empty for a bundled revision. */
  sourceUrls: z.record(z.string(), z.string().url()).default({}),
  installedAt: isoDateTimeSchema,
  fetchedAt: isoDateTimeSchema.nullable(),
  /** Null ⇒ never in force. That predicate is also what protects the pending candidate from retention (FR-097). */
  promotedAt: isoDateTimeSchema.nullable(),
  supersededAt: isoDateTimeSchema.nullable(),
  flags: z.array(feedTaxonomyRevisionFlagSchema).default([]),
});
export type FeedTaxonomyRevision = z.infer<typeof feedTaxonomyRevisionSchema>;

export const feedTaxonomyRevisionListResponseSchema =
  collectionEnvelope(feedTaxonomyRevisionSchema);
export const feedTaxonomyRevisionResponseSchema = dataEnvelope(feedTaxonomyRevisionSchema);

/** One shop category that changes state if the candidate is promoted (FR-094). */
export const feedTaxonomyImpactCategorySchema = z.object({
  categoryId: uuidSchema,
  categoryName: z.string(),
  nodeExternalId: z.string().max(32),
  /** Localized path of the node as the CURRENT revision knows it — after promotion it may not exist. */
  nodeFullPath: z.string().nullable(),
  effect: z.enum(['becomes_stale', 'becomes_live', 'loses_coverage']),
  /** Descendants that lose their inherited value through this category (FR-094). */
  descendantsLosingCoverage: z.number().int().nonnegative(),
});
export type FeedTaxonomyImpactCategory = z.infer<typeof feedTaxonomyImpactCategorySchema>;

export const feedTaxonomyRevisionImpactResponseSchema = dataEnvelope(
  z.object({
    providerCode: taxonomyProviderCodeSchema,
    candidateRevision: z.string().max(32),
    /** Null when the provider has no revision in force yet — then nothing can go stale. */
    currentRevision: z.string().max(32).nullable(),
    nodeCountCurrent: z.number().int().nonnegative(),
    nodeCountCandidate: z.number().int().nonnegative(),
    nodesAdded: z.number().int().nonnegative(),
    nodesRemoved: z.number().int().nonnegative(),
    mappings: z.object({
      total: z.number().int().nonnegative(),
      wouldRemainLive: z.number().int().nonnegative(),
      /** The number the operator must echo back on promote (FR-095). */
      wouldBecomeStale: z.number().int().nonnegative(),
      wouldBecomeLive: z.number().int().nonnegative(),
    }),
    categories: z.object({
      total: z.number().int().nonnegative(),
      coveredNow: z.number().int().nonnegative(),
      /** Counts inherited coverage, not only explicit mappings — the whole point of FR-094. */
      coveredAfter: z.number().int().nonnegative(),
      losingCoverage: z.number().int().nonnegative(),
    }),
    /** Capped for display; the full set is the stale review list after promotion. */
    affected: z.array(feedTaxonomyImpactCategorySchema).max(200),
    affectedTruncated: z.boolean(),
  }),
);

export const promoteFeedTaxonomyRevisionRequestSchema = z.object({
  /**
   * The figure the impact preview showed. Recomputed server-side; a mismatch is
   * refused `409 impact_changed` (FR-095). This is what makes "the operator saw
   * the impact" a server-side fact rather than a UI convention, and it catches
   * the real case: a colleague edited mappings while the preview sat open.
   */
  expectedStaleMappingCount: z.number().int().nonnegative(),
});
export type PromoteFeedTaxonomyRevisionRequest = z.infer<
  typeof promoteFeedTaxonomyRevisionRequestSchema
>;

export const feedTaxonomyCheckTriggerSchema = z.enum(['scheduled', 'manual']);
export type FeedTaxonomyCheckTrigger = z.infer<typeof feedTaxonomyCheckTriggerSchema>;

export const feedTaxonomyCheckOutcomeSchema = z.enum([
  'unchanged',
  'installed',
  'rejected',
  'failed',
]);
export type FeedTaxonomyCheckOutcome = z.infer<typeof feedTaxonomyCheckOutcomeSchema>;

/** Why a check did not install anything. Closed set — the admin renders a translated line per value. */
export const feedTaxonomyCheckReasonSchema = z.enum([
  'transport',
  'not_found',
  'http_status',
  'not_taxonomy',
  'empty',
  'too_large',
  'truncated',
  'no_nodes',
  'implausible',
  'incomplete_languages',
]);
export type FeedTaxonomyCheckReason = z.infer<typeof feedTaxonomyCheckReasonSchema>;

export const feedTaxonomyCheckSchema = z.object({
  id: uuidSchema,
  providerCode: taxonomyProviderCodeSchema,
  trigger: feedTaxonomyCheckTriggerSchema,
  startedAt: isoDateTimeSchema,
  /** Null while in flight — also the predicate that refuses an overlapping check (FR-096). */
  finishedAt: isoDateTimeSchema.nullable(),
  outcome: feedTaxonomyCheckOutcomeSchema.nullable(),
  reason: feedTaxonomyCheckReasonSchema.nullable(),
  /** One human-readable line. Never a stack trace, never response bytes. */
  detail: z.string().max(500).nullable(),
  httpStatus: z.number().int().nullable(),
  bytesRead: z.number().int().nonnegative().nullable(),
  /** Recorded whatever the outcome — this is what makes "unchanged" auditable. */
  contentHash: z.string().max(64).nullable(),
  installedTaxonomyId: uuidSchema.nullable(),
});
export type FeedTaxonomyCheck = z.infer<typeof feedTaxonomyCheckSchema>;

export const feedTaxonomyCheckListResponseSchema = collectionEnvelope(feedTaxonomyCheckSchema);
export const feedTaxonomyCheckResponseSchema = dataEnvelope(feedTaxonomyCheckSchema);

export const startFeedTaxonomyCheckRequestSchema = z.object({
  /**
   * Required, and named deliberately. The design sketch had this optional with
   * "omitted ⇒ every provider", but the response envelope is **one** check —
   * `dataEnvelope(feedTaxonomyCheckSchema)` — so an omitted provider could not
   * be answered without either inventing a second envelope or picking one of
   * the two checks arbitrarily. The admin always sends the provider tab the
   * operator is looking at, and the scheduled job (which does sweep both
   * providers) needs no request body at all.
   */
  providerCode: taxonomyProviderCodeSchema,
});
export type StartFeedTaxonomyCheckRequest = z.infer<typeof startFeedTaxonomyCheckRequestSchema>;

/**
 * Source-URL validation, applied at settings-write time AND again immediately
 * before the request (FR-091). Twice, because settings can also be written by a
 * seed, a migration or an overlay, so the request-time check is the one that
 * actually holds. The address-range and redirect checks are NOT expressible in
 * Zod and live in the fetcher — see research §R23.
 */
export const feedTaxonomySourceUrlSchema = z
  .string()
  .url()
  .max(500)
  .refine((value) => value.startsWith('https://'), {
    message: 'Taxonomy source URLs must use https.',
  })
  .refine((value) => !/^https:\/\/[^/]*@/.test(value), {
    message: 'Taxonomy source URLs must not carry credentials.',
  })
  .refine((value) => !value.includes('#'), {
    message: 'Taxonomy source URLs must not carry a fragment.',
  });

// ---------------------------------------------------------------------------
// (9) Template portability envelope (FR-012 – FR-018)
// ---------------------------------------------------------------------------

export const FEED_TEMPLATE_DOCUMENT_FORMAT_VERSION = 1;

/**
 * Deliberately carries NO uuid, NO timestamp, NO feed binding and NO secret, so
 * two exports of an unchanged template are byte-identical (FR-013). Bindings
 * travel as stable definition KEYS, which is what makes cross-installation
 * import resolvable at all.
 */
export const feedTemplateDocumentSchema = z.object({
  formatVersion: z.literal(FEED_TEMPLATE_DOCUMENT_FORMAT_VERSION),
  template: z.object({
    name: z.string().min(1).max(200),
    description: z.string().max(2000).nullable(),
    providerCode: feedProviderCodeSchema,
    outputFormat: feedOutputFormatSchema,
    itemGranularity: feedItemGranularitySchema,
    taxonomyProviderCode: taxonomyProviderCodeSchema.nullable(),
    /**
     * Bounded by the same ceiling as `createFeedTemplateRequestSchema.fields`.
     * A document is untrusted input from another installation, so the size of
     * what an import may insert in one transaction is decided here, before any
     * of it is read.
     */
    fields: z
      .array(
        z.object({
          outputName: z.string().min(1).max(128),
          sourceKind: feedFieldSourceKindSchema,
          sourceKey: z.string().max(128).nullable(),
          constantValue: z.string().max(2048).nullable(),
          fallbackValue: z.string().max(2048).nullable(),
          providerRequired: z.boolean(),
          transform: feedFieldTransformSchema.nullable(),
          transformArg: z.string().max(64).nullable(),
          sortOrder: z.number().int().nonnegative(),
          /**
           * Travels with the document: it is a key into the `product_feeds` i18n
           * namespace, which ships with the module on every installation, so a
           * Google-derived template keeps its glosses after a cross-installation
           * import. An unknown key renders as no gloss, never as a raw key.
           */
          helpKey: z.string().max(128).nullable(),
        }),
      )
      .max(200),
  }),
});
export type FeedTemplateDocument = z.infer<typeof feedTemplateDocumentSchema>;

export const importFeedTemplateRequestSchema = z.object({
  document: feedTemplateDocumentSchema,
  /** Required when the name collides with an existing template (FR-017). */
  onNameConflict: z.enum(['create_copy', 'replace']).optional(),
});
export type ImportFeedTemplateRequest = z.infer<typeof importFeedTemplateRequestSchema>;

export const importFeedTemplateResponseSchema = dataEnvelope(
  z.object({
    template: feedTemplateSchema,
    /** Fields whose source key does not exist locally; imported as unbound (FR-015). */
    unresolvedBindings: z.array(
      z.object({
        outputName: z.string(),
        sourceKind: feedFieldSourceKindSchema,
        sourceKey: z.string(),
      }),
    ),
  }),
);
export type ImportFeedTemplateResponse = z.infer<typeof importFeedTemplateResponseSchema>;

// ---------------------------------------------------------------------------
// (10) Module error codes
// ---------------------------------------------------------------------------

export const PRODUCT_FEED_ERROR_CODES = {
  TEMPLATE_IS_SYSTEM: 'template_is_system',
  TEMPLATE_IN_USE: 'template_in_use',
  DUPLICATE_OUTPUT_NAME: 'duplicate_output_name',
  UNBOUND_TEMPLATE_FIELDS: 'unbound_template_fields',
  TAXONOMY_REQUIRED_FOR_PROVIDER_CATEGORY: 'taxonomy_required_for_provider_category',
  GROUPING_FIELD_REQUIRED_FOR_VARIANT_GRANULARITY:
    'grouping_field_required_for_variant_granularity',
  FEED_ALREADY_RUNNING: 'feed_already_running',
  FEED_DISABLED: 'feed_disabled',
  TOKEN_REVOKED: 'token_revoked',
  TEMPLATE_NAME_CONFLICT: 'template_name_conflict',
  INVALID_TEMPLATE_DOCUMENT: 'invalid_template_document',
  UNKNOWN_TAXONOMY_NODE: 'unknown_taxonomy_node',
  /** `POST /checks` while the master switch is off (FR-087) — the response names the setting. */
  TAXONOMY_FETCH_DISABLED: 'taxonomy_fetch_disabled',
  /** A check for that provider is already in flight (FR-096). */
  TAXONOMY_CHECK_IN_PROGRESS: 'taxonomy_check_in_progress',
  /** `expectedStaleMappingCount` no longer matches the recomputed impact (FR-095). */
  IMPACT_CHANGED: 'impact_changed',
  /** The revision is already the one in force. */
  TAXONOMY_REVISION_ALREADY_CURRENT: 'taxonomy_revision_already_current',

  // Feature 070 — delivery.
  /** The target address is refused by the egress guard (SR-2, SR-4). */
  DELIVERY_TARGET_REFUSED: 'delivery_target_refused',
  /** `POST /delivery/test` on a feed that has no delivery configuration. */
  DELIVERY_NOT_CONFIGURED: 'delivery_not_configured',
  /** The connection test is rate-limited per feed (SR-5). */
  DELIVERY_TEST_RATE_LIMITED: 'delivery_test_rate_limited',
} as const;
export type ProductFeedErrorCode =
  (typeof PRODUCT_FEED_ERROR_CODES)[keyof typeof PRODUCT_FEED_ERROR_CODES];

// ---------------------------------------------------------------------------
// (11) Settings codes (Settings module, group `product_feeds`)
// ---------------------------------------------------------------------------

export const PRODUCT_FEED_SETTING_CODES = {
  /**
   * Feature 074 — the operator-activation control (Constitution XVII), and the
   * only one of these codes that decides whether the module exists. It is not
   * the same switch as `TAXONOMY_FETCH_ENABLED` below, which governs one
   * outbound refresh inside a module that is present.
   */
  ACTIVATION: 'product_feeds.enabled',
  ARTEFACT_RETENTION_COUNT: 'product_feeds.artefact_retention_count',
  MAX_CONCURRENT_RUNS: 'product_feeds.max_concurrent_runs',
  SKIP_SHARE_FAILURE_THRESHOLD: 'product_feeds.skip_share_failure_threshold',
  STALE_CLAIM_TIMEOUT_MINUTES: 'product_feeds.stale_claim_timeout_minutes',
  RUN_ISSUE_CAP: 'product_feeds.run_issue_cap',
  PUBLIC_FETCH_RATE_LIMIT_PER_MINUTE: 'product_feeds.public_fetch_rate_limit_per_minute',
  /** Above this many shop categories the mapping surface switches from tree to paged flat list. */
  CATEGORY_MAPPING_TREE_LIMIT: 'product_feeds.category_mapping_tree_limit',

  // Group `product_feeds_taxonomy` — revision refresh (FR-086 – FR-099).
  /**
   * Master switch. **Defaults to `false`** and off is a first-class state: when
   * it is off no Job Scheduler exists, `POST /checks` is refused, and the module
   * makes no outbound request at all (FR-087, research §R24).
   */
  TAXONOMY_FETCH_ENABLED: 'product_feeds.taxonomy_fetch_enabled',
  /**
   * 5-field cron, held to `isValidCronExpression` by the module's settings
   * write validator and again where it is read. Default `0 4 * * 1`, UTC.
   */
  TAXONOMY_FETCH_CRON: 'product_feeds.taxonomy_fetch_cron',
  /** Per-deployment overridable source URLs — a mirror or an internal proxy (FR-090). */
  TAXONOMY_SOURCE_URL_GOOGLE_EN: 'product_feeds.taxonomy_source_url_google_en',
  TAXONOMY_SOURCE_URL_GOOGLE_PL: 'product_feeds.taxonomy_source_url_google_pl',
  TAXONOMY_SOURCE_URL_META_EN: 'product_feeds.taxonomy_source_url_meta_en',
  TAXONOMY_SOURCE_URL_META_PL: 'product_feeds.taxonomy_source_url_meta_pl',
  /** Retained revisions per provider; the three protected classes are never counted out (FR-097). */
  TAXONOMY_REVISION_RETENTION_COUNT: 'product_feeds.taxonomy_revision_retention_count',

  // Feature 070 — delivery (group `product_feeds`).
  /** Attempts per published artefact before the delivery is abandoned (FR-104). */
  DELIVERY_MAX_ATTEMPTS: 'product_feeds.delivery_max_attempts',
  /** Ceiling on `POST /delivery/test` per feed per hour (SR-5). */
  DELIVERY_TEST_RATE_LIMIT_PER_HOUR: 'product_feeds.delivery_test_rate_limit_per_hour',
} as const;

/**
 * Egress safety limits are deliberately NOT settings (FR-091, research §R23):
 * they are safety floors, not operator policy, and an admin screen must not be
 * able to widen an SSRF guard.
 */
export const TAXONOMY_FETCH_LIMITS = {
  /** Per-request abort, via `AbortController` — the `SgtmClient` precedent. */
  REQUEST_TIMEOUT_MS: 20_000,
  /** Whole check, across both languages of one provider. */
  CHECK_BUDGET_MS: 120_000,
  /** Enforced while reading the stream, never trusted from `Content-Length`. */
  MAX_RESPONSE_BYTES: 8 * 1024 * 1024,
  /** Every hop re-validated against the same rules. */
  MAX_REDIRECTS: 3,
  /** Below this a parsed file is treated as truncated rather than as a small taxonomy. */
  MIN_PLAUSIBLE_NODES: 500,
  /** Checks retained per provider — roughly five months of weekly history. */
  CHECK_HISTORY_PER_PROVIDER: 20,
} as const;

// ---------------------------------------------------------------------------
// (12) Feed delivery — feature 070
//
// Where a successful run's artefact is PUSHED, and by what protocol. Delivery
// runs after publication, never instead of it, so the pull URL keeps working
// for a feed that uses both (spec § Scope).
//
// The operator request named five protocols; they are three mechanisms. `HTTP
// Server`, `API` and `GraphQL` are the same two fields with the same help text
// in the reference screenshots, so they are ONE stored protocol (`http`) with
// an operator-visible label. Three code paths that must be kept byte-identical
// forever is three ways to file the same bug.
// ---------------------------------------------------------------------------

/** The three mechanisms. Stored verbatim on `product_feed_deliveries.protocol`. */
export const feedDeliveryProtocolSchema = z.enum(['sftp', 'ftp', 'http']);
export type FeedDeliveryProtocol = z.infer<typeof feedDeliveryProtocolSchema>;

/**
 * The operator's vocabulary for the `http` protocol. Presentation only: it
 * selects a label and nothing else, and every value behaves identically.
 */
export const feedDeliveryHttpLabelSchema = z.enum(['http_server', 'api', 'graphql']);
export type FeedDeliveryHttpLabel = z.infer<typeof feedDeliveryHttpLabelSchema>;

export const feedDeliveryStatusSchema = z.enum(['succeeded', 'failed']);
export type FeedDeliveryStatus = z.infer<typeof feedDeliveryStatusSchema>;

/**
 * Why an attempt failed, as a closed set an operator can be told about in their
 * own language. `failureDetail` carries the transport's own words, redacted
 * (FR-108); this is what the admin renders.
 */
export const feedDeliveryFailureReasonSchema = z.enum([
  /** The configuration is incomplete or its credential is gone. */
  'not_configured',
  /** The egress guard refused the address (SR-2, SR-4). */
  'target_refused',
  /** The host answered but rejected the credentials. */
  'authentication_failed',
  /** No usable connection — DNS, TCP, TLS or timeout. */
  'connection_failed',
  /** Connected and authenticated, but the transfer itself did not complete. */
  'transfer_failed',
  /** An HTTP target answered with a non-2xx status. */
  'rejected_by_target',
  /** The artefact's bytes could not be read back from storage. */
  'artefact_unavailable',
  'internal_error',
]);
export type FeedDeliveryFailureReason = z.infer<typeof feedDeliveryFailureReasonSchema>;

/**
 * A transport refusal an operator can be told about, carrying the closed-set
 * reason above and the transport's own words.
 *
 * Adapters throw this rather than a bare `Error` so `product_feeds` does not
 * have to guess a reason from a message, and the service's classifier decides
 * on `instanceof`.
 *
 * **It lives here rather than beside the adapter interface because an adapter
 * is a contribution and its author is not always the module** (feature 080,
 * T040b). Every delivery adapter this platform runs is contributed from
 * outside `product_feeds` — the composition roots contribute the real three and
 * the test harness contributes refusing ones — so the class has to be nameable
 * from outside without naming the module's sources. Once the module is a
 * package that is not a style preference: a second evaluation of the module's
 * source is a second class object, `instanceof` is false across the two copies,
 * and every declared refusal silently reclassifies as `internal_error` and
 * becomes retryable (D-160.6.1; the same shape that made a KSeF outage answer
 * `UNEXPECTED`). `@endora-commerce/contracts` is resolved once, so the
 * comparison holds.
 *
 * `detail` is **not** redacted by the thrower — an adapter does not know the
 * full secret set. `DeliveryService` redacts on the way to the attempt row
 * (FR-108).
 */
export class FeedDeliveryError extends Error {
  override readonly name = 'FeedDeliveryError';
  constructor(
    readonly reason: FeedDeliveryFailureReason,
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
  }
}

/**
 * The header names whose VALUE is treated as a secret and stored through the
 * credentials module rather than in the configuration row (FR-107).
 *
 * A closed prefix/suffix rule rather than an operator toggle: an operator who
 * has to remember to tick "this one is secret" will one day not, and the token
 * lands in a jsonb column that every read returns. Matching is
 * case-insensitive on the header name.
 */
export const FEED_DELIVERY_SECRET_HEADER_NAMES = [
  'authorization',
  'proxy-authorization',
  'cookie',
] as const;
export const FEED_DELIVERY_SECRET_HEADER_SUFFIXES = [
  '-key',
  '-token',
  '-secret',
  '-password',
  '-auth',
] as const;

/** True when this header's value must be stored as a secret (FR-107). */
export function isSecretDeliveryHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if ((FEED_DELIVERY_SECRET_HEADER_NAMES as readonly string[]).includes(lower)) return true;
  return FEED_DELIVERY_SECRET_HEADER_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * The sentinel a read returns in place of a stored secret, and which a write
 * may send back to mean "keep what is there". The credentials module's own
 * write-only semantics, applied rather than re-invented.
 */
export const FEED_DELIVERY_REDACTED = '[redacted]';

/** RFC 7230 field-name grammar, minus the characters no real header uses. */
const headerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/, 'invalid_header_name');

/** No CR/LF: a header value that can inject a second header is a request smuggler. */
const headerValueSchema = z
  .string()
  .max(2048)
  .regex(/^[^\r\n]*$/, 'invalid_header_value');

export const feedDeliveryHeaderInputSchema = z.object({
  name: headerNameSchema,
  value: headerValueSchema,
});
export type FeedDeliveryHeaderInput = z.infer<typeof feedDeliveryHeaderInputSchema>;

/**
 * A header as read back. A secret one carries `value: null` and `isSet`, never
 * the stored token — the same rule the credentials DTO applies to every secret
 * field.
 */
export const feedDeliveryHeaderSchema = z.object({
  name: z.string(),
  value: z.string().nullable(),
  secret: z.boolean(),
  isSet: z.boolean(),
});
export type FeedDeliveryHeader = z.infer<typeof feedDeliveryHeaderSchema>;

const MAX_DELIVERY_HEADERS = 25;

/**
 * The write body of `PUT /api/v1/admin/product-feeds/:id/delivery`.
 *
 * A discriminated union on `protocol`, so a body carrying an SFTP host and an
 * HTTP request URL is unrepresentable at the API boundary even though the table
 * is deliberately permissive (plan.md § Data model).
 *
 * `password` and `privateKey` are **write-only**: omitted, blank or
 * `[redacted]` preserves the stored envelope, so editing a directory path can
 * never silently erase a key.
 */
const deliveryCommonSchema = {
  enabled: z.boolean(),
  /** Optimistic lock. Absent on the first write, which is the create. */
  expectedVersion: z.number().int().nonnegative().optional(),
};

const hostFieldSchema = z.string().trim().min(1).max(255);
const portFieldSchema = z.number().int().min(1).max(65_535).nullable();

export const upsertFeedDeliveryRequestSchema = z.discriminatedUnion('protocol', [
  z.object({
    ...deliveryCommonSchema,
    protocol: z.literal('sftp'),
    host: hostFieldSchema,
    port: portFieldSchema.optional(),
    username: z.string().trim().min(1).max(255),
    password: z.string().max(1024).optional(),
    privateKey: z.string().max(32_768).optional(),
    directoryPath: z.string().trim().max(1024).optional(),
  }),
  z.object({
    ...deliveryCommonSchema,
    protocol: z.literal('ftp'),
    host: hostFieldSchema,
    port: portFieldSchema.optional(),
    username: z.string().trim().min(1).max(255),
    password: z.string().max(1024).optional(),
    directoryPath: z.string().trim().max(1024).optional(),
    /** FTP's own connection mode. Passive is the one that works behind NAT. */
    passiveMode: z.boolean().optional(),
  }),
  z.object({
    ...deliveryCommonSchema,
    protocol: z.literal('http'),
    /** Presentation only — HTTP Server / API / GraphQL all POST identically. */
    httpLabel: feedDeliveryHttpLabelSchema.optional(),
    /** `https` only (SR-4); validated again against the egress guard on write. */
    requestUrl: z.string().trim().min(1).max(2048),
    headers: z.array(feedDeliveryHeaderInputSchema).max(MAX_DELIVERY_HEADERS).optional(),
  }),
]);
export type UpsertFeedDeliveryRequest = z.infer<typeof upsertFeedDeliveryRequestSchema>;

/**
 * The delivery configuration as read back. Every secret is a boolean; nothing
 * on this shape can be replayed as a credential (FR-107).
 */
export const feedDeliveryConfigSchema = z.object({
  id: uuidSchema,
  productFeedId: uuidSchema,
  enabled: z.boolean(),
  protocol: feedDeliveryProtocolSchema,
  httpLabel: feedDeliveryHttpLabelSchema.nullable(),
  host: z.string().nullable(),
  /** Null means "the protocol's own default" — 22 for SFTP, 21 for FTP. */
  port: z.number().int().nullable(),
  username: z.string().nullable(),
  directoryPath: z.string().nullable(),
  passiveMode: z.boolean(),
  requestUrl: z.string().nullable(),
  headers: z.array(feedDeliveryHeaderSchema),
  passwordSet: z.boolean(),
  privateKeySet: z.boolean(),
  version: z.number().int(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type FeedDeliveryConfig = z.infer<typeof feedDeliveryConfigSchema>;

/** `GET`/`PUT /api/v1/admin/product-feeds/:id/delivery`. `null` means unconfigured. */
export const feedDeliveryConfigResponseSchema = dataEnvelope(feedDeliveryConfigSchema.nullable());

/**
 * One recorded attempt (FR-105). `target` is the **redacted display form** —
 * `sftp://user@host:22/path`, never a password and never a header value.
 */
export const feedDeliveryAttemptSchema = z.object({
  id: uuidSchema,
  productFeedId: uuidSchema,
  feedRunId: uuidSchema.nullable(),
  feedArtefactId: uuidSchema.nullable(),
  protocol: feedDeliveryProtocolSchema,
  target: z.string(),
  status: feedDeliveryStatusSchema,
  failureReason: feedDeliveryFailureReasonSchema.nullable(),
  failureDetail: z.string().nullable(),
  /** 1-based, so "attempt 3 of 5" reads the way an operator counts. */
  attempt: z.number().int().positive(),
  /** A "Test Connection" attempt (FR-106) — it delivered no artefact. */
  isTest: z.boolean(),
  startedAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
  durationMs: z.number().int().nullable(),
});
export type FeedDeliveryAttempt = z.infer<typeof feedDeliveryAttemptSchema>;

/** `GET /api/v1/admin/product-feeds/:id/delivery/attempts`. */
export const feedDeliveryAttemptListResponseSchema = collectionEnvelope(
  feedDeliveryAttemptSchema,
);

/** `POST /api/v1/admin/product-feeds/:id/delivery/test` (FR-106). */
export const feedDeliveryTestResponseSchema = dataEnvelope(
  z.object({
    ok: z.boolean(),
    failureReason: feedDeliveryFailureReasonSchema.nullable(),
    failureDetail: z.string().nullable(),
    attempt: feedDeliveryAttemptSchema,
  }),
);

/**
 * Egress and transport safety limits. Not settings, for the reason
 * `TAXONOMY_FETCH_LIMITS` is not: an admin screen that can widen an SSRF guard
 * or remove a timeout is an SSRF guard with an off switch.
 */
export const FEED_DELIVERY_LIMITS = {
  /** Per-attempt ceiling on the whole transfer, whatever the protocol. */
  TRANSFER_TIMEOUT_MS: 300_000,
  /** Connect + authenticate. A host that cannot answer this fast is down. */
  CONNECT_TIMEOUT_MS: 20_000,
  /**
   * One hop, re-validated, and the credential headers are re-attached only if
   * the host is unchanged (SR-3).
   */
  MAX_REDIRECTS: 1,
  /** Attempts retained per feed. */
  ATTEMPT_HISTORY_PER_FEED: 50,
  /** Delivery attempts per published artefact, unless the setting overrides it. */
  DEFAULT_MAX_ATTEMPTS: 5,
  /** Backoff base; the worker multiplies it exponentially per attempt. */
  RETRY_BACKOFF_MS: 60_000,
  /** `POST /delivery/test` per feed per hour, unless the setting overrides it. */
  DEFAULT_TEST_RATE_LIMIT_PER_HOUR: 20,
  /** The fixed, non-operator-controlled body a `http` connection test sends (SR-5). */
  TEST_PAYLOAD: 'endora-commerce feed delivery connection test',
  /** The filename a test writes and removes on an SFTP/FTP target. */
  TEST_FILENAME: '.endora-delivery-test',
} as const;
