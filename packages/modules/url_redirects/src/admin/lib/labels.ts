import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';
import {
  URL_REDIRECT_ORIGINS,
  type UrlRedirectListedOrigin,
  type UrlRedirectRule,
  type UrlRedirectSimulatedRow,
  type UrlRedirectTestResult,
  type UrlRedirectTestRun,
  type UrlRedirectUndoConflict,
  type UrlRedirectUndoStatus,
} from '@endora-commerce/contracts';

/**
 * The module's enum labels (`specs/conventions/module-i18n.md`): each value names a key in this
 * module's own bundle, resolved with `useTranslation('url_redirects')`.
 */

export const matchTypeLabels = defineEnumLabels<UrlRedirectRule['matchType']>({
  exact: 'matchType.exact',
  prefix: 'matchType.prefix',
  pattern: 'matchType.pattern',
});

/** One line under the match type field: what the source covers. */
export const matchTypeHints = defineEnumLabels<UrlRedirectRule['matchType']>({
  exact: 'form.hint.matchType.exact',
  prefix: 'form.hint.matchType.prefix',
  pattern: 'form.hint.matchType.pattern',
});

export const queryHandlingLabels = defineEnumLabels<UrlRedirectRule['queryHandling']>({
  ignore: 'queryHandling.ignore',
  pass: 'queryHandling.pass',
  match: 'queryHandling.match',
});

/** One line under the field, per choice: what it does to the visitor's query string. */
export const queryHandlingHints = defineEnumLabels<UrlRedirectRule['queryHandling']>({
  ignore: 'form.hint.queryHandling.ignore',
  pass: 'form.hint.queryHandling.pass',
  match: 'form.hint.queryHandling.match',
});

export const appliesLabels = defineEnumLabels<UrlRedirectRule['applies']>({
  always: 'applies.always',
  if_not_found: 'applies.if_not_found',
});

export const appliesHints = defineEnumLabels<UrlRedirectRule['applies']>({
  always: 'form.hint.applies.always',
  if_not_found: 'form.hint.applies.if_not_found',
});

/** The status as a string, the way a `<select>` and a query string carry it. */
export type StatusCodeValue = '301' | '302' | '307' | '308' | '410';

export const statusCodeLabels = defineEnumLabels<StatusCodeValue>({
  '301': 'statusCode.301',
  '302': 'statusCode.302',
  '307': 'statusCode.307',
  '308': 'statusCode.308',
  '410': 'statusCode.410',
});

/** The short redirect type the list shows over the new address: the code and what it means. */
export const statusCodeShortLabels = defineEnumLabels<StatusCodeValue>({
  '301': 'statusCode.short.301',
  '302': 'statusCode.short.302',
  '307': 'statusCode.short.307',
  '308': 'statusCode.short.308',
  '410': 'statusCode.short.410',
});

/** One line under the status field: what the visitor and search engines are told. */
export const statusCodeHints = defineEnumLabels<StatusCodeValue>({
  '301': 'form.hint.statusCode.301',
  '302': 'form.hint.statusCode.302',
  '307': 'form.hint.statusCode.307',
  '308': 'form.hint.statusCode.308',
  '410': 'form.hint.statusCode.410',
});

/** Who created the rule; `product` and `blog` are the former keys their owners keep (read-only). */
export const originLabels = defineEnumLabels<UrlRedirectListedOrigin>({
  manual: 'origin.manual',
  import: 'origin.import',
  automatic: 'origin.automatic',
  not_found_log: 'origin.not_found_log',
  product: 'origin.product',
  blog: 'origin.blog',
});

/** The origins a rule of this module has, and the two read-only ones kept by their owners. */
export const RULE_ORIGINS = URL_REDIRECT_ORIGINS;
export const OWNER_ORIGINS = ['product', 'blog'] as const;

/**
 * Whether a listed row is a rule of this module, which may be opened and selected. Any other
 * origin — a former key its owner keeps, or a value added later (`@extensible`) — is a row with an
 * id that is no rule's, shown read-only (`contracts/admin-api.md` §1, T155).
 */
export function isRuleOrigin(origin: string): boolean {
  return (RULE_ORIGINS as readonly string[]).includes(origin);
}

export const healthLabels = defineEnumLabels<UrlRedirectRule['health']>({
  in_force: 'health.in_force',
  in_force_lazy: 'health.in_force_lazy',
  shadowed_by_live_page: 'health.shadowed_by_live_page',
  behind_redirect_to_live_page: 'health.behind_redirect_to_live_page',
  shadows_live_page: 'health.shadows_live_page',
  lazy_only_when_not_found: 'health.lazy_only_when_not_found',
  target_moved: 'health.target_moved',
  target_unavailable: 'health.target_unavailable',
  target_missing: 'health.target_missing',
  language_not_served: 'health.language_not_served',
  channel_inactive: 'health.channel_inactive',
  dropped_loop: 'health.dropped_loop',
  unsafe_target: 'health.unsafe_target',
  source_protected: 'health.source_protected',
  disabled: 'health.disabled',
  not_compiled: 'health.not_compiled',
  kept_by_owner: 'health.kept_by_owner',
  kept_by_owner_inactive: 'health.kept_by_owner_inactive',
});

/**
 * How a health reads at a glance: in force, in force with a caveat, not in force, or neither — off,
 * not applied yet, kept by its owner (redirecting or not), or a value added later (`@extensible`).
 */
export function healthTone(health: string): 'success' | 'warning' | 'destructive' | 'secondary' {
  switch (health) {
    case 'in_force':
    case 'in_force_lazy':
      return 'success';
    case 'shadows_live_page':
    case 'lazy_only_when_not_found':
    case 'target_moved':
    case 'shadowed_by_live_page':
    case 'behind_redirect_to_live_page':
      return 'warning';
    case 'target_unavailable':
    case 'target_missing':
    case 'language_not_served':
    case 'channel_inactive':
    case 'dropped_loop':
    case 'unsafe_target':
    case 'source_protected':
      return 'destructive';
    default:
      return 'secondary';
  }
}

export const targetKindLabels = defineEnumLabels<UrlRedirectRule['target']['kind']>({
  path: 'targetKind.path',
  url: 'targetKind.url',
  entity: 'targetKind.entity',
  none: 'targetKind.none',
});

/**
 * Names for the entity types known today (research R-19). They only name a type: which types are
 * offered is `GET /target-entity-types`' answer (T157), and a type with no name here — one a later
 * module registers — is shown as registered.
 */
export const entityTypeLabels = defineEnumLabels<'product' | 'category' | 'cms_page' | 'blog_post' | 'blog_category' | 'filter_landing_page'>({
  product: 'entityType.product',
  category: 'entityType.category',
  cms_page: 'entityType.cms_page',
  blog_post: 'entityType.blog_post',
  blog_category: 'entityType.blog_category',
  filter_landing_page: 'entityType.filter_landing_page',
});

/** The channel-level compile warning, beside the per-rule ones that are health values. */
export const channelWarningLabels = defineEnumLabels<'automatic_overflow'>({
  automatic_overflow: 'status.warning.automatic_overflow',
});

/** A tester row's result, simulated or live (`specs/213-url-redirects/` T106). */
export const testOutcomeLabels = defineEnumLabels<UrlRedirectSimulatedRow['outcome'] | UrlRedirectTestResult['outcome']>({
  pass: 'tester.outcome.pass',
  fail: 'tester.outcome.fail',
  redirected: 'tester.outcome.redirected',
  gone: 'tester.outcome.gone',
  no_rule: 'tester.outcome.no_rule',
  not_redirected: 'tester.outcome.not_redirected',
  not_an_address: 'tester.outcome.not_an_address',
  loop: 'tester.outcome.loop',
  too_many_hops: 'tester.outcome.too_many_hops',
  restricted: 'tester.outcome.restricted',
  left_allowed_hosts: 'tester.outcome.left_allowed_hosts',
  restricted_not_checked: 'tester.outcome.restricted_not_checked',
  error: 'tester.outcome.error',
});

/** A live tester run's state. */
export const testRunStatusLabels = defineEnumLabels<UrlRedirectTestRun['status']>({
  queued: 'tester.status.queued',
  running: 'tester.status.running',
  completed: 'tester.status.completed',
  failed: 'tester.status.failed',
  cancelled: 'tester.status.cancelled',
});

/** Why a live tester row ended `error`. */
export const testErrorLabels = defineEnumLabels<'timeout' | 'destination_refused' | 'response_too_large' | 'network' | 'invalid_location' | 'request_limit' | 'not_an_address'>({
  timeout: 'tester.error.timeout',
  destination_refused: 'tester.error.destination_refused',
  response_too_large: 'tester.error.response_too_large',
  network: 'tester.error.network',
  invalid_location: 'tester.error.invalid_location',
  request_limit: 'tester.error.request_limit',
  not_an_address: 'tester.error.not_an_address',
});

/** A bulk deletion's undo state (`contracts/admin-api.md` §2a). */
export const undoStatusLabels = defineEnumLabels<UrlRedirectUndoStatus>({
  none: 'deletions.status.none',
  partially_reverted: 'deletions.status.partially_reverted',
  reverted: 'deletions.status.reverted',
});

/** Why the undo of a bulk deletion left a rule out. */
export const undoConflictLabels = defineEnumLabels<UrlRedirectUndoConflict['reason']>({
  source_taken: 'undoConflict.source_taken',
  changed_since_operation: 'undoConflict.changed_since_operation',
  loop: 'undoConflict.loop',
  chain: 'undoConflict.chain',
  no_longer_valid: 'undoConflict.no_longer_valid',
});
