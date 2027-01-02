import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { Alert, AlertDescription, Badge, Button, Combobox, DecimalInput, Label } from '@endora-commerce/admin-kit/ui';
import { useLookupOptions } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { loadOrganizations } from '../lib/use-rule-fields.js';
import { useLimitNames, type LimitKind, type Names, type PromotionLimits } from '../lib/use-limit-names.js';

export interface RestrictionsDraft extends PromotionLimits {
  /** As typed, with a dot for the decimal sign; `''` for none. */
  minCart: string;
}

/** Whether limits only the older discount reads are set. */
export const hasOlderLimits = (limits: PromotionLimits): boolean =>
  limits.productId !== null || limits.categoryId !== null || limits.criteria.length > 0;

/** Whether every one of `ids` has a name here. */
const allNamed = (names: Names, ids: readonly string[]): boolean => names instanceof Map && ids.every((id) => names.has(id));

type Criterion = PromotionLimits['criteria'][number];

/**
 * What limits a promotion beside its rule (issue #3990): the minimum cart value, the organization and
 * the customer group, which every promotion reads, and the product, the category and the criteria,
 * which only the older discount does. Those last come from the API or an import; here they can be
 * removed, and new conditions belong in the rule.
 */
export function PromotionRestrictions({
  value,
  stored,
  onChange,
  ignoredBy,
  disabled,
}: {
  value: RestrictionsDraft;
  /** What the promotion holds on the server; `null` for a new one. */
  stored: PromotionLimits | null;
  onChange: (change: Partial<RestrictionsDraft>) => void;
  /** What gives the discount without reading the older limits, if it does not. */
  ignoredBy: 'action' | 'freeDelivery' | null;
  disabled: boolean;
}): ReactNode {
  const t = useTranslation('core');
  const tp = useTranslation('promotions');
  const id = useId();
  const { names, failed, retry } = useLimitNames(stored);
  const organizationsChosen = useMemo(() => (value.organizationId === null ? [] : [value.organizationId]), [value.organizationId]);
  const organizations = useLookupOptions({ load: loadOrganizations, chosen: organizationsChosen });
  const groupOptions = useMemo(
    () => (names.customerGroups instanceof Map ? [...names.customerGroups].map(([group, label]) => ({ value: group, label })) : []),
    [names.customerGroups],
  );

  /** The names of `ids`, and how many of them have none. */
  const say = (kind: LimitKind, ids: readonly string[]): string => {
    const known: Names = names[kind];
    if (known === null) return tp('edit.restrictions.loading');
    if (known === 'failed') return tp('edit.restrictions.notLoaded', { count: ids.length });
    const found = ids.flatMap((one) => known.get(one) ?? []);
    const missing = ids.length - found.length;
    return [...found, ...(missing === 0 ? [] : [tp('edit.restrictions.unavailableCount', { count: missing })])].join(', ');
  };
  const sayCriterion = (criterion: Criterion): { label: string; text: string } => {
    switch (criterion.type) {
      case 'attribute': {
        const known = names.attributes instanceof Map ? names.attributes.get(criterion.attributeKey) : undefined;
        return {
          label: tp('edit.restrictions.attribute'),
          text: tp('list.criterion.attribute', {
            attribute: known ?? criterion.attributeKey,
            op: tp(`list.criterion.op.${criterion.op}`),
            values: criterion.values.map(String).join(criterion.op === 'range' ? ' – ' : ', '),
          }),
        };
      }
      case 'category':
        return { label: tp('edit.restrictions.categories'), text: say('categories', criterion.categoryIds) };
      case 'product':
        return { label: tp('edit.restrictions.products'), text: say('products', criterion.productIds) };
      case 'customerGroup':
        return { label: tp('edit.restrictions.customerGroups'), text: say('customerGroups', criterion.customerGroupIds) };
      case 'organization':
        return { label: tp('edit.restrictions.organizations'), text: say('organizations', criterion.organizationIds) };
    }
  };
  const older = [
    ...(value.productId === null
      ? []
      : [{ key: 'product', label: tp('edit.restrictions.product'), text: say('products', [value.productId]), fixed: false, remove: { productId: null } }]),
    ...(value.categoryId === null
      ? []
      : [{ key: 'category', label: tp('edit.restrictions.category'), text: say('categories', [value.categoryId]), fixed: false, remove: { categoryId: null } }]),
    ...value.criteria.map((criterion, index) => ({
      key: `criterion-${index}`,
      ...sayCriterion(criterion),
      // An organization that has no name here is shown, not changed.
      fixed: criterion.type === 'organization' && !allNamed(names.organizations, criterion.organizationIds),
      remove: { criteria: value.criteria.filter((_, other) => other !== index) },
    })),
  ];

  // The button pressed goes with its row, so the focus moves to the next one, or to the list (WCAG 2.4.3).
  const list = useRef<HTMLDivElement>(null);
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    if (removedAt.current === null) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>('li button') ?? [];
    (buttons[Math.min(removedAt.current, buttons.length - 1)] ?? list.current)?.focus();
    removedAt.current = null;
  }, [older.length]);

  /** What a picker shows, and says below itself, for a chosen record that has no name. */
  const unnamed = (kind: LimitKind, chosen: string | null, listed: boolean): { label: string; hint: string | null } => {
    const known = names[kind];
    if (chosen === null || listed || (known instanceof Map && known.has(chosen))) {
      return { label: (chosen !== null && known instanceof Map && known.get(chosen)) || '', hint: null };
    }
    if (known === null) return { label: tp('edit.restrictions.loading'), hint: null };
    return known === 'failed'
      ? { label: tp('edit.restrictions.nameNotLoaded'), hint: null }
      : { label: tp('edit.restrictions.unavailable'), hint: tp('edit.restrictions.unavailableHint') };
  };
  const organizationListed = organizations.options.some((option) => option.value === value.organizationId);
  const organization = unnamed('organizations', value.organizationId, organizationListed);
  const organizationFixed =
    value.organizationId !== null && !organizationListed && !allNamed(names.organizations, [value.organizationId]);
  const group = unnamed('customerGroups', value.customerGroupId, false);

  return (
    <>
      <div className="grid gap-4 md:grid-cols-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-min`}>{tp('edit.restrictions.minCart')}</Label>
          <DecimalInput
            id={`${id}-min`}
            min={0}
            places={2}
            value={value.minCart}
            aria-describedby={`${id}-min-hint`}
            onValueChange={(minCart) => onChange({ minCart })}
          />
          <p id={`${id}-min-hint`} className="text-xs text-muted-foreground">
            {tp('edit.restrictions.minCartHint')}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-organization`}>{tp('edit.restrictions.organization')}</Label>
          <Combobox<string>
            id={`${id}-organization`}
            options={[...organizations.options]}
            value={value.organizationId}
            onChange={(organizationId) => onChange({ organizationId })}
            onSearchChange={organizations.search}
            loading={(!organizations.loaded && organizations.error === null) || organizations.searchState === 'searching'}
            errorMessage={
              organizations.error !== null || organizations.searchState === 'failed' ? tp('edit.restrictions.listFailed') : undefined
            }
            placeholder={tp('edit.restrictions.everyOrganization')}
            selectedLabel={organization.label}
            ariaDescribedBy={organization.hint === null ? undefined : `${id}-organization-hint`}
            clearable
            disabled={disabled || organizationFixed}
          />
          {organization.hint === null ? null : (
            <p id={`${id}-organization-hint`} className="text-xs text-muted-foreground">
              {tp('edit.restrictions.organizationFixed')}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-group`}>{tp('edit.restrictions.customerGroup')}</Label>
          <Combobox<string>
            id={`${id}-group`}
            options={groupOptions}
            value={value.customerGroupId}
            onChange={(customerGroupId) => onChange({ customerGroupId })}
            loading={names.customerGroups === null}
            errorMessage={names.customerGroups === 'failed' ? tp('edit.restrictions.listFailed') : undefined}
            placeholder={tp('edit.restrictions.everyGroup')}
            selectedLabel={group.label}
            ariaDescribedBy={group.hint === null ? undefined : `${id}-group-hint`}
            clearable
            disabled={disabled}
          />
          {group.hint === null ? null : (
            <p id={`${id}-group-hint`} className="text-xs text-muted-foreground">
              {group.hint}
            </p>
          )}
        </div>
      </div>
      {failed ? (
        <Alert variant="warning">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            {tp('edit.restrictions.namesFailed')}
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              {t('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {stored !== null && hasOlderLimits(stored) ? (
        <div
          ref={list}
          tabIndex={-1}
          role="group"
          aria-labelledby={`${id}-older`}
          aria-describedby={`${id}-older-hint`}
          className="flex flex-col gap-2"
        >
          <h4 id={`${id}-older`} className="text-sm font-medium">
            {tp('edit.restrictions.older')}
          </h4>
          <p id={`${id}-older-hint`} className="text-xs text-muted-foreground">
            {older.length === 0
              ? tp('edit.restrictions.olderRemoved')
              : [
                  ...(ignoredBy === null ? [] : [tp(`edit.restrictions.ignoredBy.${ignoredBy}`)]),
                  tp('edit.restrictions.olderHint'),
                ].join(' ')}
          </p>
          {older.length === 0 ? null : (
            <ul className="divide-y rounded-md border">
              {older.map((limit, index) => (
                <li key={limit.key} className="flex items-start justify-between gap-3 p-3">
                  <div className="min-w-0 text-sm">
                    <span className="font-medium">{limit.label}: </span>
                    <span className="break-words">{limit.text}</span>
                    {ignoredBy === null ? null : (
                      <Badge variant="secondary" className="ml-2">
                        {tp('edit.restrictions.ignored')}
                      </Badge>
                    )}
                  </div>
                  {disabled || limit.fixed ? null : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      aria-label={tp('edit.restrictions.removeNamed', { limit: `${limit.label}: ${limit.text}` })}
                      onClick={() => {
                        removedAt.current = index;
                        onChange(limit.remove);
                      }}
                    >
                      {tp('edit.restrictions.remove')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </>
  );
}
