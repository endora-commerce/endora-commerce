import { useEffect, useMemo, useState } from 'react';
import {
  useLookupOptions,
  type LookupRequest,
  type RuleAttributeField,
  type RuleFieldOptions,
  type RuleFieldSearches,
} from '@endora-commerce/admin-kit/components';
import type { PromotionRule } from '@endora-commerce/contracts';
import { promotionsClient } from '../api/promotions-client.js';

type RuleFieldOption = NonNullable<RuleFieldOptions[string]>[number];

/** The organizations a rule names, in any of its conditions. */
function organizationsOf(rule: PromotionRule): string[] {
  if (rule.kind === 'group') return rule.children.flatMap(organizationsOf);
  if (rule.kind === 'condition' && rule.field.kind === 'builtin' && rule.field.key === 'organization') {
    return rule.values.map(String);
  }
  return [];
}

/** What a picker of organizations asks its list with; it needs no more than `promotions:read`. */
export const loadOrganizations = async (request: LookupRequest): Promise<RuleFieldOption[]> =>
  (await promotionsClient.ruleTargetOrganizations(request)).map((o) => ({ value: o.id, label: o.name || o.id }));

/**
 * What the shared `RuleBuilder` needs to edit a promotion rule: the attributes a condition may use
 * and the lists its values are picked from. The promotion editor and the rule library both take it
 * from here (issue #3754). A list that does not load leaves its field a text box.
 */
export function useRuleFields(rule: PromotionRule): {
  attributeFields: RuleAttributeField[];
  fieldOptions: RuleFieldOptions;
  fieldSearches: RuleFieldSearches;
} {
  const [attributeFields, setAttributeFields] = useState<RuleAttributeField[]>([]);
  const [fixed, setFixed] = useState<RuleFieldOptions>({});
  const chosen = useMemo(() => organizationsOf(rule), [rule]);
  const organizations = useLookupOptions({ load: loadOrganizations, chosen });

  useEffect(() => {
    void promotionsClient
      .ruleAttributes()
      .then((items) =>
        setAttributeFields(items.map((a) => ({
            attributeKey: a.key,
            label: a.labelDefault || a.key,
            kind: a.valueType === 'number' || a.valueType === 'price' ? 'number' : 'string',
          }))),
      )
      .catch(() => setAttributeFields([]));
    void (async (): Promise<void> => {
      try {
        const [groups, cats, pays, ships] = await Promise.all([
          promotionsClient.ruleTarget('customer-groups'),
          promotionsClient.ruleTarget('categories'),
          promotionsClient.ruleTarget('payment-methods'),
          promotionsClient.ruleTarget('delivery-methods'),
        ]);
        setFixed({
          customerGroup: groups.map((g) => ({ value: g.id, label: g.name || g.code || g.id })),
          category: cats.map((c) => ({ value: c.id, label: c.name || c.slug || c.id })),
          paymentMethod: pays.map((p) => ({ value: p.code ?? p.id, label: p.name || p.code || p.id })),
          deliveryMethod: ships.map((s) => ({ value: s.code ?? s.id, label: s.name || s.code || s.id })),
        });
      } catch {
        setFixed({});
      }
    })();
  }, []);

  const { options, loaded, unresolved, search, searchState } = organizations;
  const fieldOptions = useMemo<RuleFieldOptions>(() => {
    if (!loaded) return fixed;
    // A value whose name is still on its way stands as it is; only an answer without it says it is not in the list.
    const waiting = [...unresolved].map((value) => ({ value, label: value }));
    return { ...fixed, organization: [...options, ...waiting].sort((a, b) => a.label.localeCompare(b.label)) };
  }, [fixed, loaded, options, unresolved]);
  const fieldSearches = useMemo<RuleFieldSearches>(
    () => ({ organization: { onSearch: search, state: searchState } }),
    [search, searchState],
  );
  return { attributeFields, fieldOptions, fieldSearches };
}
