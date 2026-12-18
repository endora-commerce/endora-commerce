import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';
import type { UrlRedirectRule } from '@endora-commerce/contracts';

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
export const originLabels = defineEnumLabels<UrlRedirectRule['origin'] | 'product' | 'blog'>({
  manual: 'origin.manual',
  import: 'origin.import',
  automatic: 'origin.automatic',
  not_found_log: 'origin.not_found_log',
  product: 'origin.product',
  blog: 'origin.blog',
});

/** The origins a rule of this module has, and the two read-only ones kept by their owners. */
export const RULE_ORIGINS = ['manual', 'import', 'automatic', 'not_found_log'] as const;
export const OWNER_ORIGINS = ['product', 'blog'] as const;

export const healthLabels = defineEnumLabels<UrlRedirectRule['health']>({
  in_force: 'health.in_force',
  in_force_lazy: 'health.in_force_lazy',
  shadowed_by_live_page: 'health.shadowed_by_live_page',
  shadows_live_page: 'health.shadows_live_page',
  lazy_only_when_not_found: 'health.lazy_only_when_not_found',
  target_moved: 'health.target_moved',
  target_unavailable: 'health.target_unavailable',
  target_missing: 'health.target_missing',
  language_not_served: 'health.language_not_served',
  channel_inactive: 'health.channel_inactive',
  dropped_loop: 'health.dropped_loop',
  unsafe_target: 'health.unsafe_target',
  disabled: 'health.disabled',
  not_compiled: 'health.not_compiled',
});

/** How a health reads at a glance: in force, in force with a caveat, not in force, or off. */
export function healthTone(health: UrlRedirectRule['health']): 'success' | 'warning' | 'destructive' | 'secondary' {
  switch (health) {
    case 'in_force':
    case 'in_force_lazy':
      return 'success';
    case 'shadows_live_page':
    case 'lazy_only_when_not_found':
    case 'target_moved':
    case 'shadowed_by_live_page':
      return 'warning';
    case 'disabled':
    case 'not_compiled':
      return 'secondary';
    default:
      return 'destructive';
  }
}

/**
 * Who the last compile serves the rule to (research R-20): everyone, or only a signed-in buyer
 * who may see the target, where the page would be not found.
 */
export const tierLabels = defineEnumLabels<UrlRedirectRule['tier']>({
  public: 'tier.public',
  lazy: 'tier.lazy',
  none: 'tier.none',
});

export const targetKindLabels = defineEnumLabels<UrlRedirectRule['target']['kind']>({
  path: 'targetKind.path',
  url: 'targetKind.url',
  entity: 'targetKind.entity',
  none: 'targetKind.none',
});

/**
 * The entity types the address sources register today (research R-19). The form offers these and
 * any stored type besides; a type with no admin picker is entered by id.
 */
export const entityTypeLabels = defineEnumLabels<'product' | 'category' | 'cms_page' | 'blog_post' | 'blog_category'>({
  product: 'entityType.product',
  category: 'entityType.category',
  cms_page: 'entityType.cms_page',
  blog_post: 'entityType.blog_post',
  blog_category: 'entityType.blog_category',
});

/** The channel-level compile warning, beside the per-rule ones that are health values. */
export const channelWarningLabels = defineEnumLabels<'automatic_overflow'>({
  automatic_overflow: 'status.warning.automatic_overflow',
});
