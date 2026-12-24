import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';
import type { FilterLandingPageState, FilterLandingPageWarning } from '@endora-commerce/contracts';

/**
 * The module's enum labels (`specs/conventions/module-i18n.md`): each value names a key in this
 * module's own bundle, resolved with `useTranslation('filter_landing_pages')`.
 */

/** A page's derived state (`data-model.md` §3). */
export const stateLabels = defineEnumLabels<FilterLandingPageState>({
  ok: 'state.ok',
  inactive: 'state.inactive',
  needs_attention: 'state.needs_attention',
  category_unavailable: 'state.category_unavailable',
  channel_unavailable: 'state.channel_unavailable',
});

/** How a state reads at a glance; the badge always carries its words too. */
export function stateTone(state: string): 'success' | 'warning' | 'destructive' | 'secondary' {
  switch (state) {
    case 'ok':
      return 'success';
    case 'needs_attention':
      return 'warning';
    case 'category_unavailable':
    case 'channel_unavailable':
      return 'destructive';
    default:
      return 'secondary';
  }
}

/** Why a page is not served, as `stateReasons` names it; a reason added later is shown as itself. */
export const stateReasonLabels = defineEnumLabels<
  'attribute_missing' | 'attribute_not_filterable' | 'attribute_type_unsupported' | 'value_missing' | 'deleted' | 'inactive' | 'unreachable' | 'not_assigned'
>({
  attribute_missing: 'stateReason.attribute_missing',
  attribute_not_filterable: 'stateReason.attribute_not_filterable',
  attribute_type_unsupported: 'stateReason.attribute_type_unsupported',
  value_missing: 'stateReason.value_missing',
  deleted: 'stateReason.deleted',
  inactive: 'stateReason.inactive',
  unreachable: 'stateReason.unreachable',
  not_assigned: 'stateReason.not_assigned',
});

/** The live check's warnings (FR-031, FR-041); each takes the version's language as `{language}`. */
export const warningLabels = defineEnumLabels<FilterLandingPageWarning['code']>({
  LANDING_NO_MATCHING_PRODUCTS: 'warning.LANDING_NO_MATCHING_PRODUCTS',
  LANDING_DUPLICATES_CATEGORY: 'warning.LANDING_DUPLICATES_CATEGORY',
  LANDING_ADDRESS_SHADOWS_REDIRECT: 'warning.LANDING_ADDRESS_SHADOWS_REDIRECT',
});
