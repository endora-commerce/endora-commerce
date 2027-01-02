import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, Copy } from 'lucide-react';
import { ApiError, isDraftEqual, useAuth, useDetailResource, useFocusFirstInvalid, usePageSizePreference } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, Checkbox, DetailSkeleton, EditorSection, Input, Label, PageHeader, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, DecimalInput, focusInvalidDecimal } from '@endora-commerce/admin-kit/ui';
import {
  ImmediateBadge,
  PaginationFooter,
  ProductPicker,
  RuleBuilder,
  StickyFormActions,
  useConfirmDialog,
  useUnsavedChangesGuard,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { isUuidShape, type PromotionAction, type PromotionActionType, type PromotionRule } from '@endora-commerce/contracts';
import { promotionsClient, promotionRulesClient, type Coupon } from '../api/promotions-client.js';
import { ACTION_TYPES, effectValue } from '../lib/effect-value.js';
import { usePromotionTimeZone } from '../lib/use-promotion-time-zone.js';
import { useRuleFields } from '../lib/use-rule-fields.js';
import { CouponGeneratorForm } from '../components/CouponGeneratorForm.js';
import { hasOlderLimits, PromotionRestrictions, type RestrictionsDraft } from '../components/PromotionRestrictions.js';
import { endsBeforeStart, ValidityFields, type RefusedDate } from '../components/ValidityFields.js';
import type { PromotionRuleRecord } from '@endora-commerce/contracts';

/** Deep-copy a rule definition so the promotion owns an independent snapshot. */
function cloneRule(rule: PromotionRule): PromotionRule {
  return JSON.parse(JSON.stringify(rule)) as PromotionRule;
}

function defaultAction(type: PromotionActionType): PromotionAction {
  switch (type) {
    case 'free_delivery':
      return { type };
    case 'percentage_off_cart':
      return { type, percent: 10 };
    case 'amount_off_cart':
      return { type, amount: 10, currency: 'PLN' };
    case 'buy_x_get_y_free':
      return { type, buyQuantity: 2, freeQuantity: 1, target: 'cheapest' };
    case 'spend_x_percent_off':
      return { type, spendStep: 100, percent: 5, currency: 'PLN' };
    case 'spend_x_amount_off':
      return { type, spendStep: 100, amount: 5, currency: 'PLN' };
    case 'every_nth_product_percent_off':
      return { type, nth: 3, percent: 50 };
    case 'buy_x_units_y_free':
      return { type, productId: '', buyUnits: 2, freeUnits: 1 };
    case 'buy_x_units_percent_off':
      return { type, productId: '', buyUnits: 3, percent: 10 };
    case 'buy_x_units_amount_off':
      return { type, productId: '', buyUnits: 3, amount: 10, currency: 'PLN' };
  }
}

/** What the form holds — and, once read or saved, what the stored promotion holds. */
interface PromotionDraft extends RestrictionsDraft {
  name: string;
  description: string;
  code: string;
  isActive: boolean;
  priority: number;
  stopFurther: boolean;
  /** Instants, as stored. */
  validFrom: string | null;
  validUntil: string | null;
  /**
   * `null` while the stored discount is one this form cannot edit: the older `kind` and `value`,
   * or an action type another module registered. An action would replace it, so only the operator
   * chooses one, and a save without one leaves the stored discount alone.
   */
  action: PromotionAction | null;
  rule: PromotionRule;
  usageGlobal: string;
  usagePerOrg: string;
  usagePerCustomer: string;
}

const NEW_DRAFT: PromotionDraft = {
  name: '',
  description: '',
  code: '',
  isActive: true,
  priority: 0,
  stopFurther: false,
  validFrom: null,
  validUntil: null,
  minCart: '',
  organizationId: null,
  customerGroupId: null,
  productId: null,
  categoryId: null,
  criteria: [],
  action: defaultAction('percentage_off_cart'),
  rule: { kind: 'all' },
  usageGlobal: '',
  usagePerOrg: '',
  usagePerCustomer: '',
};

/**
 * Whether a rule holds nothing the operator built — "every cart", or groups of
 * nothing. Copying a saved rule over such a rule loses nothing, so it is not asked.
 */
export function isEmptyPromotionRule(rule: PromotionRule): boolean {
  if (rule.kind === 'all') return true;
  if (rule.kind === 'group') return rule.children.every(isEmptyPromotionRule);
  return false;
}

export const PromotionEditPage = (): ReactNode => {
  const t = useTranslation('core');
  const tp = useTranslation('promotions');
  const { language } = useTranslationContext();
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const isNew = !id;

  const [draft, setDraft] = useState<PromotionDraft>(NEW_DRAFT);
  // Issue #1546 (SALES-23) — the last saved state, so the bar can say when the form differs.
  const [saved, setSaved] = useState<PromotionDraft>(NEW_DRAFT);
  const patch = useCallback((change: Partial<PromotionDraft>): void => {
    setDraft((d) => ({ ...d, ...change }));
  }, []);
  const [savedRules, setSavedRules] = useState<PromotionRuleRecord[]>([]);
  // Legacy promotions that linked a saved rule by id: resolved into an
  // independent snapshot once `savedRules` has loaded.
  /** Whether the saved rules have answered, well or badly, and how often they were asked for. */
  const [rulesRead, setRulesRead] = useState(false);
  const [rulesAttempt, setRulesAttempt] = useState(0);
  const [pendingRuleId, setPendingRuleId] = useState<string | null>(null);
  const ruleFields = useRuleFields(draft.rule);
  const zone = usePromotionTimeZone();
  /** The action is for one product and a save found none chosen. */
  const [productMissing, setProductMissing] = useState(false);
  /** Why the server refused the code: another promotion has it. */
  const [codeTaken, setCodeTaken] = useState<string | null>(null);
  const [refusedDate, setRefusedDate] = useState<RefusedDate | null>(null);
  /** Issue #3808 — a condition holds values that must not be saved. */
  const ruleInvalid = useRef(false);
  const { containerRef, refuse } = useFocusFirstInvalid<HTMLFormElement>();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { confirm, confirmDialog } = useConfirmDialog();

  useEffect(() => {
    setRulesRead(false);
    void promotionRulesClient
      .list()
      .then(setSavedRules)
      .catch(() => setSavedRules([]))
      .finally(() => setRulesRead(true));
  }, [rulesAttempt]);

  // Issue #1447 (DS-14, SALES-06) — the stored promotion is read once into the
  // form. Until it arrives a skeleton stands in for the form; a read that fails
  // shows its error and a retry instead of an empty form whose Save would
  // overwrite the promotion with blanks.
  const resource = useDetailResource(id ?? '', async () => {
    if (!id) return null;
    const p = await promotionsClient.get(id);
    if (!p.rule && p.ruleId) setPendingRuleId(p.ruleId);
    const loaded: PromotionDraft = {
      name: p.name,
      description: p.description ?? '',
      code: p.code ?? '',
      isActive: p.isActive,
      priority: p.priority,
      stopFurther: p.stopFurther,
      validFrom: p.validFrom,
      validUntil: p.validUntil,
      minCart: p.minCartSubtotal === null ? '' : String(p.minCartSubtotal),
      organizationId: p.organizationId,
      customerGroupId: p.customerGroupId,
      productId: p.productId,
      categoryId: p.categoryId,
      criteria: p.criteria,
      action: p.action && ACTION_TYPES.includes(p.action.type) ? p.action : null,
      rule: p.rule ?? { kind: 'all' },
      usageGlobal: p.usageLimitGlobal != null ? String(p.usageLimitGlobal) : '',
      usagePerOrg: p.usageLimitPerOrganization != null ? String(p.usageLimitPerOrganization) : '',
      usagePerCustomer: p.usageLimitPerCustomer != null ? String(p.usageLimitPerCustomer) : '',
    };
    setDraft(loaded);
    setSaved(loaded);
    return p;
  });

  // Resolve a legacy linked rule into an independent snapshot once the saved
  // rule list is available. It is what the promotion already applies, not an
  // edit, so the saved state takes it too.
  useEffect(() => {
    if (!pendingRuleId) return;
    const found = savedRules.find((r) => r.id === pendingRuleId);
    if (found) {
      const resolved = cloneRule(found.definition);
      setDraft((d) => ({ ...d, rule: resolved }));
      setSaved((s) => ({ ...s, rule: resolved }));
      setPendingRuleId(null);
    }
  }, [pendingRuleId, savedRules]);

  const dirty = !isDraftEqual(draft, saved);

  const stored = resource.data;
  const ownRule = stored?.rule != null;
  /** The stored discount the form cannot edit, in words; `null` when it can. */
  const keptDiscount = ((): string | null => {
    if (!stored) return null;
    if (stored.action) {
      return ACTION_TYPES.includes(stored.action.type)
        ? null
        : tp('edit.contributed.option', { type: stored.action.type });
    }
    if (!stored.kind) return null;
    const kind = tp(`list.kind.${stored.kind}`);
    return stored.kind === 'free_delivery' ? kind : `${kind}: ${effectValue(stored, language, tp)}`;
  })();
  /** Limits only the older discount reads (`matchingLines`); an action knows only the rule, and free delivery neither. */
  const ignoredBy =
    draft.action !== null || stored?.action ? 'action' : stored?.kind === 'free_delivery' ? 'freeDelivery' : null;
  const oldLimits = stored != null && !stored.action && stored.kind !== 'free_delivery' && hasOlderLimits(draft);
  const keptDiscountText = (discount: string): string => {
    if (draft.action) {
      return [
        tp('edit.keptDiscount.replaced', { discount }),
        ...(oldLimits ? [tp('edit.keptDiscount.limitsLost')] : []),
      ].join(' ');
    }
    if (stored?.action) return tp('edit.contributed.kept');
    return [
      tp('edit.keptDiscount.kept', { discount }),
      ...(oldLimits ? [tp('edit.keptDiscount.limited')] : []),
      tp('edit.keptDiscount.ruleUnused'),
    ].join(' ');
  };

  const intOrNull = (s: string): number | null => {
    const n = Number(s);
    return s.trim() === '' || !Number.isFinite(n) ? null : Math.trunc(n);
  };

  /** Sends the draft; resolves whether it was stored. A refusal is said in the bar. */
  const persist = useCallback(async (): Promise<boolean> => {
    if (focusInvalidDecimal(containerRef.current)) return false;
    if (ruleInvalid.current) {
      setError(t('ruleBuilder.values.invalid'));
      refuse();
      return false;
    }
    // Half a date reads as an empty field; saved as one, it would take the stored date away.
    const half = [...(containerRef.current?.querySelectorAll<HTMLInputElement>('input[type="datetime-local"]') ?? [])].find(
      (input) => input.validity.badInput,
    );
    const changed = (field: keyof PromotionDraft): boolean => !isDraftEqual(draft[field], saved[field]);
    const late = endsBeforeStart(draft.validFrom, draft.validUntil) && (changed('validFrom') || changed('validUntil'));
    const date: RefusedDate | null = half
      ? { field: half.name as RefusedDate['field'], problem: 'unfinished' }
      : late
        ? { field: 'validUntil', problem: 'endsBeforeStart' }
        : null;
    setRefusedDate(date);
    if (date) {
      setError(tp(`edit.validity.${date.problem}`));
      refuse();
      return false;
    }
    if (draft.action && 'productId' in draft.action && draft.action.productId === '') {
      setProductMissing(true);
      setError(tp('edit.actionProduct.missing'));
      refuse();
      return false;
    }
    setError(null);
    setSaving(true);
    try {
      const payload = {
        name: draft.name,
        description: draft.description.trim() === '' ? null : draft.description,
        isActive: draft.isActive,
        priority: draft.priority,
        stopFurther: draft.stopFurther,
        ...(draft.action ? { action: draft.action } : {}),
        // A promotion without a rule of its own sends one only when the operator changed it: a
        // linked saved rule keeps its link, and one that could not be read never becomes "every cart".
        ...(isNew || ownRule || !isDraftEqual(draft.rule, saved.rule) ? { rule: draft.rule } : {}),
        code: draft.code.trim() === '' ? null : draft.code,
        // Only what the operator changed: a limit whose record is gone stays as it is stored.
        ...(changed('validFrom') ? { validFrom: draft.validFrom } : {}),
        ...(changed('validUntil') ? { validUntil: draft.validUntil } : {}),
        ...(changed('minCart') ? { minCartSubtotal: draft.minCart.trim() === '' ? null : Number(draft.minCart) } : {}),
        ...(changed('organizationId') ? { organizationId: draft.organizationId } : {}),
        ...(changed('customerGroupId') ? { customerGroupId: draft.customerGroupId } : {}),
        ...(changed('productId') ? { productId: draft.productId } : {}),
        ...(changed('categoryId') ? { categoryId: draft.categoryId } : {}),
        ...(changed('criteria') ? { criteria: draft.criteria } : {}),
        usageLimitGlobal: intOrNull(draft.usageGlobal),
        usageLimitPerOrganization: intOrNull(draft.usagePerOrg),
        usageLimitPerCustomer: intOrNull(draft.usagePerCustomer),
      };
      if (isNew) await promotionsClient.create(payload);
      else await promotionsClient.update(id, payload);
      setSaved(draft);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('promotions.error.save'));
      if (err instanceof ApiError && err.envelope.error.code === 'PROMOTION_CODE_TAKEN') {
        setCodeTaken(err.envelope.error.message);
        refuse();
      }
      return false;
    } finally {
      setSaving(false);
    }
  }, [draft, saved, ownRule, isNew, id, t, tp, refuse, containerRef]);

  const guard = useUnsavedChangesGuard({
    dirty,
    onSave: persist,
    onDiscard: () => setDraft(saved),
  });

  const onSubmit = useCallback(
    async (e: FormEvent): Promise<void> => {
      e.preventDefault();
      if (await persist()) navigate('/promotions');
    },
    [persist, navigate],
  );

  /**
   * Copies a saved rule into the promotion. Over a rule the operator built it
   * asks first, because the copy replaces the whole rule (WCAG 3.3.4).
   */
  const copySavedRule = async (ruleId: string): Promise<void> => {
    const found = savedRules.find((r) => r.id === ruleId);
    if (!found) return;
    if (!isEmptyPromotionRule(draft.rule)) {
      const ok = await confirm({
        title: t('promotions.edit.ruleCopyTitle'),
        message: t('promotions.edit.ruleCopyMessage', { name: found.name }),
        confirmLabel: t('promotions.edit.ruleCopyConfirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    patch({ rule: cloneRule(found.definition) });
  };

  // A role that may only read sees the promotion, with nothing that would be refused.
  const canWrite = hasPermission('promotions:write');

  if (!isNew && resource.initialLoading) {
    return <DetailSkeleton label={t('promotions.loading')} tabs={false} />;
  }
  if (!isNew && resource.data === null) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          {resource.error instanceof ApiError
            ? resource.error.envelope.error.message
            : t('promotions.error.load')}
          <Button variant="outline" size="sm" onClick={(): void => void resource.refresh()}>
            {t('common.action.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <>
      <PageHeader
        title={isNew ? t('promotions.edit.titleNew') : canWrite ? t('promotions.edit.titleEdit') : saved.name}
      />
      {canWrite ? null : (
        <Alert className="mb-4">
          <AlertDescription>{tp('readOnly.promotion')}</AlertDescription>
        </Alert>
      )}
      {/* Issue #1546 (SALES-23) — one card of sections, all committed by the one Save
          (Common Region); the Save ends the form and stays in view while it scrolls (Fitts). */}
      <form ref={containerRef} onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
        <fieldset disabled={!canWrite} className="min-w-0">
          <Card>
            <CardContent className="space-y-(--section-gap)">
              <EditorSection title={t('promotions.edit.general')} contentClassName="grid gap-4 md:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="name">{t('promotions.field.name')}</Label>
                  <Input id="name" value={draft.name} onChange={(e) => patch({ name: e.target.value })} required />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="code">{t('promotions.field.code')}</Label>
                  <Input
                    id="code"
                    value={draft.code}
                    aria-invalid={codeTaken === null ? undefined : true}
                    aria-describedby={codeTaken === null ? undefined : 'code-taken'}
                    onChange={(e) => {
                      setCodeTaken(null);
                      patch({ code: e.target.value });
                    }}
                  />
                  {codeTaken === null ? null : (
                    <p id="code-taken" className="text-xs text-destructive">
                      {codeTaken}
                    </p>
                  )}
                </div>
                <div className="flex flex-col gap-1 md:col-span-2">
                  <Label htmlFor="description">{t('promotions.field.description')}</Label>
                  <Input
                    id="description"
                    value={draft.description}
                    onChange={(e) => patch({ description: e.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="priority">{t('promotions.field.priority')}</Label>
                  <Input
                    id="priority"
                    type="number"
                    value={draft.priority}
                    onChange={(e) => patch({ priority: Math.trunc(Number(e.target.value) || 0) })}
                  />
                </div>
                <div className="flex items-center gap-4 pt-6">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={draft.isActive} onChange={(e) => patch({ isActive: e.target.checked })} />
                    {t('promotions.field.active')}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={draft.stopFurther} onChange={(e) => patch({ stopFurther: e.target.checked })} />
                    {t('promotions.field.stopFurther')}
                  </label>
                </div>
              </EditorSection>

              <EditorSection title={tp('edit.validity.title')}>
                <ValidityFields
                  validFrom={draft.validFrom}
                  validUntil={draft.validUntil}
                  onChange={(change) => {
                    setRefusedDate(null);
                    patch(change);
                  }}
                  zone={zone}
                  refused={refusedDate}
                />
              </EditorSection>

              <EditorSection title={t('promotions.edit.action')} contentClassName="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="actionType">{t('promotions.edit.actionType')}</Label>
                  <Select
                    id="actionType"
                    className="w-72"
                    value={draft.action?.type ?? ''}
                    onChange={(e) =>
                      patch({ action: e.target.value === '' ? null : defaultAction(e.target.value as PromotionActionType) })
                    }
                  >
                    {keptDiscount !== null ? <option value="">{keptDiscount}</option> : null}
                    {ACTION_TYPES.map((tpe) => (
                      <option key={tpe} value={tpe}>
                        {t(`action.${tpe}`)}
                      </option>
                    ))}
                  </Select>
                </div>
                {draft.action ? (
                  <ActionConfigEditor
                    action={draft.action}
                    onChange={(action) => {
                      setProductMissing(false);
                      patch({ action });
                    }}
                    productMissing={productMissing}
                    disabled={!canWrite}
                  />
                ) : null}
                {keptDiscount !== null ? (
                  <Alert variant={draft.action ? 'warning' : 'default'}>
                    <AlertDescription>{keptDiscountText(keptDiscount)}</AlertDescription>
                  </Alert>
                ) : null}
              </EditorSection>

              <EditorSection title={t('promotions.edit.rule')} contentClassName="flex flex-col gap-3">
                {pendingRuleId !== null ? (
                  rulesRead ? (
                    <Alert variant="warning">
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                        {tp('edit.linkedRule.notLoaded')}
                        <Button type="button" variant="outline" size="sm" onClick={() => setRulesAttempt((n) => n + 1)}>
                          {t('common.action.retry')}
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : (
                    <p className="text-sm text-muted-foreground">{tp('edit.linkedRule.loading')}</p>
                  )
                ) : (
                  <>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="ruleCopyFrom">{t('promotions.edit.ruleCopyFrom')}</Label>
                      <Select
                        id="ruleCopyFrom"
                        className="w-72"
                        value=""
                        disabled={savedRules.length === 0}
                        aria-describedby="ruleCopyHint"
                        onChange={(e) => void copySavedRule(e.target.value)}
                      >
                        <option value="">—</option>
                        {savedRules.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </Select>
                      <p id="ruleCopyHint" className="text-xs text-muted-foreground">
                        {t('promotions.edit.ruleCopyHint')}
                      </p>
                    </div>
                    <RuleBuilder
                      value={draft.rule}
                      onChange={(rule) => patch({ rule })}
                      onInvalidChange={(invalid) => {
                        ruleInvalid.current = invalid;
                      }}
                      {...ruleFields}
                      // This screen has option sets too (payment and delivery methods),
                      // so it gets the same value picker — and its copy translated
                      // rather than the component's English fallback.
                      labels={{
                        valuesPlaceholder: t('ruleBuilder.values.placeholder'),
                        valuesLabel: t('ruleBuilder.values.label'),
                        valuesSearchPlaceholder: t('ruleBuilder.values.search'),
                      }}
                    />
                  </>
                )}
              </EditorSection>

              <EditorSection
                title={tp('edit.restrictions.title')}
                description={tp('edit.restrictions.description')}
                contentClassName="flex flex-col gap-4"
              >
                <PromotionRestrictions
                  value={draft}
                  stored={stored ?? null}
                  onChange={patch}
                  ignoredBy={ignoredBy}
                  disabled={!canWrite}
                />
              </EditorSection>

              <EditorSection title={t('promotions.edit.limits')} contentClassName="grid gap-4 md:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="ug">{t('limits.global')}</Label>
                  <Input id="ug" type="number" value={draft.usageGlobal} onChange={(e) => patch({ usageGlobal: e.target.value })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="uo">{t('limits.perOrganization')}</Label>
                  <Input id="uo" type="number" value={draft.usagePerOrg} onChange={(e) => patch({ usagePerOrg: e.target.value })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="uc">{t('limits.perCustomer')}</Label>
                  <Input
                    id="uc"
                    type="number"
                    value={draft.usagePerCustomer}
                    onChange={(e) => patch({ usagePerCustomer: e.target.value })}
                  />
                </div>
              </EditorSection>
            </CardContent>
          </Card>
        </fieldset>

        {/* Issue #1449 (DS-19) — the one Save ends the form and stays in view while it scrolls;
            a refused save is said here, beside it. The coupons below write on their own. */}
        {canWrite ? <StickyFormActions
          desktop="sticky"
          dirty={dirty}
          error={error}
          secondary={
            <Button type="button" variant="outline" onClick={() => guard.confirm(() => void navigate('/promotions'))}>
              {t('promotions.edit.cancel')}
            </Button>
          }
          primary={
            <Button type="submit" disabled={saving} aria-busy={saving || undefined}>
              {saving ? t('promotions.loading') : t('promotions.edit.save')}
            </Button>
          }
        /> : null}
      </form>

      {!isNew && id ? (
        <CouponsSection promotionId={id} canWrite={canWrite} />
      ) : (
        // A promotion that does not exist yet has no coupons to manage: the heading says the
        // section is there, one line says when it opens, and nothing invites a click.
        <EditorSection
          className="mt-4 text-muted-foreground"
          title={t('promotions.coupons.title')}
          description={t('promotions.coupons.saveFirst')}
        />
      )}
      {confirmDialog}
      {guard.dialog}
    </>
  );
};

// Renders a coupon code with a hover-revealed copy affordance. Clicking the
// code text or the copy icon writes the code to the clipboard; the icon briefly
// switches to a check mark to confirm.
function CouponCodeCell({ code }: { code: string }): ReactNode {
  const t = useTranslation('core');
  const [copied, setCopied] = useState(false);

  const copy = useCallback(async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API unavailable (e.g. insecure context) — silently ignore.
    }
  }, [code]);

  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={copied ? t('promotions.coupons.copied') : t('promotions.coupons.copyCode')}
      aria-label={t('promotions.coupons.copyCode')}
      className="group inline-flex items-center gap-1.5 font-mono hover:opacity-80"
    >
      {code}
      {copied ? (
        <Check className="size-3.5 text-green-600" aria-hidden />
      ) : (
        <Copy
          className="size-3.5 opacity-0 transition-opacity group-hover:opacity-60"
          aria-hidden
        />
      )}
    </button>
  );
}

function CouponsSection({ promotionId, canWrite }: { promotionId: string; canWrite: boolean }): ReactNode {
  const t = useTranslation('core');
  const tp = useTranslation('promotions');
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const { pageSize, setPageSize } = usePageSizePreference('promotion-coupons');

  const reload = useCallback(() => {
    void promotionsClient
      .listCoupons(promotionId)
      .then((rows) => {
        setCoupons(rows);
        // Drop any selection that no longer exists.
        setSelected((prev) => new Set(rows.filter((c) => prev.has(c.id)).map((c) => c.id)));
      })
      .catch(() => setCoupons([]));
  }, [promotionId]);
  useEffect(() => reload(), [reload]);

  // Keep the current page within bounds as the list or page size changes.
  const pageCount = Math.max(1, Math.ceil(coupons.length / pageSize));
  useEffect(() => {
    setPage((p) => Math.min(p, pageCount - 1));
  }, [pageCount]);
  const visibleCoupons = coupons.slice(page * pageSize, page * pageSize + pageSize);

  const add = async (): Promise<void> => {
    setErr(null);
    try {
      await promotionsClient.createCoupon(promotionId, code.trim());
      setCode('');
      reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.envelope.error.message : t('promotions.error.save'));
    }
  };

  const toggle = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allSelected = coupons.length > 0 && selected.size === coupons.length;
  const toggleAll = (): void => {
    setSelected(allSelected ? new Set() : new Set(coupons.map((c) => c.id)));
  };

  const bulkSetActive = async (isActive: boolean): Promise<void> => {
    if (selected.size === 0) return;
    setErr(null);
    setBusy(true);
    try {
      await promotionsClient.bulkSetCouponActive(promotionId, [...selected], isActive);
      reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.envelope.error.message : t('promotions.error.save'));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Issue #1546 (SALES-23) — the coupons write at once, each as its own operation, so the
    // section stands outside the form and its heading says so: the form's Save does not cover it.
    <EditorSection
      chrome="card"
      className="mt-4"
      title={
        <>
          {t('promotions.coupons.title')}
          {canWrite ? <ImmediateBadge /> : null}
        </>
      }
      contentClassName="flex flex-col gap-3"
    >
        {err ? (
          <Alert variant="destructive">
            <AlertDescription>{err}</AlertDescription>
          </Alert>
        ) : null}
        {canWrite ? (
          <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="couponCode">{t('promotions.coupons.code')}</Label>
              <Input id="couponCode" value={code} onChange={(e) => setCode(e.target.value)} className="w-64" />
            </div>
            <Button type="button" variant="outline" disabled={code.trim() === ''} onClick={() => void add()}>
              {t('promotions.coupons.add')}
            </Button>
          </div>
          <CouponGeneratorForm promotionId={promotionId} onGenerated={reload} />
          </>
        ) : null}
        {coupons.length === 0 ? (
          <p className="text-sm text-muted-foreground">{canWrite ? t('promotions.coupons.empty') : tp('readOnly.noCoupons')}</p>
        ) : (
          <>
            {canWrite ? <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || selected.size === 0}
                onClick={() => void bulkSetActive(true)}
              >
                {t('promotions.coupons.activate')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || selected.size === 0}
                onClick={() => void bulkSetActive(false)}
              >
                {t('promotions.coupons.deactivate')}
              </Button>
              {selected.size > 0 ? (
                <span className="text-sm text-muted-foreground">
                  {t('promotions.coupons.selectedCount', { count: selected.size })}
                </span>
              ) : null}
            </div> : null}
            <Table>
              <TableHeader>
                <TableRow>
                  {canWrite ? <TableHead className="w-8">
                    <Checkbox
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label={t('promotions.coupons.colCode')}
                    />
                  </TableHead> : null}
                  <TableHead>{t('promotions.coupons.colCode')}</TableHead>
                  <TableHead>{t('promotions.coupons.colScope')}</TableHead>
                  <TableHead>{t('promotions.coupons.colStatus')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleCoupons.map((c) => (
                  <TableRow key={c.id}>
                    {canWrite ? <TableCell>
                      <Checkbox
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        aria-label={c.code}
                      />
                    </TableCell> : null}
                    <TableCell>
                      <CouponCodeCell code={c.code} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {c.limitScope === 'shared_batch'
                        ? t('promotions.generator.scopeSharedBatch')
                        : t('promotions.generator.scopePerCoupon')}
                    </TableCell>
                    <TableCell>
                      <Badge variant={c.isActive ? 'success' : 'secondary'}>
                        {c.isActive
                          ? t('promotions.coupons.active')
                          : t('promotions.coupons.inactive')}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <PaginationFooter
              page={page}
              pageSize={pageSize}
              total={coupons.length}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(0);
              }}
              onPrev={() => setPage((p) => Math.max(0, p - 1))}
              onNext={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            />
          </>
        )}
    </EditorSection>
  );
}

/** Any live product may be the one an action is for. */
const ACTION_PRODUCT_RULES = { initialStatus: 'all', blockArchived: true } as const;

/** A labelled field of the action — the label is linked to its control and said in words. */
function ActionField({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}): ReactNode {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
}): ReactNode {
  return (
    <ActionField label={label}>
      {(id) => <Input id={id} type="number" value={value} onChange={(e) => onChange(Number(e.target.value) || 0)} />}
    </ActionField>
  );
}

/** An amount or a percentage of the action. */
function AmountField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
}): ReactNode {
  return (
    <ActionField label={label}>
      {(id) => <DecimalInput id={id} min={0} value={value} onValueChange={(text, readable) => onChange(readable ? Number(text) : 0)} />}
    </ActionField>
  );
}

function ActionConfigEditor({
  action,
  onChange,
  productMissing,
  disabled,
}: {
  action: PromotionAction;
  onChange: (a: PromotionAction) => void;
  productMissing: boolean;
  disabled: boolean;
}): ReactNode {
  const t = useTranslation('core');
  const grid = 'grid gap-3 md:grid-cols-3';
  const percent = t('promotions.actionField.percent');
  const amount = t('promotions.actionField.amount');
  const spendStep = t('promotions.actionField.spendStep');
  const buyUnits = t('promotions.actionField.buyUnits');
  switch (action.type) {
    case 'free_delivery':
      return <p className="text-sm text-muted-foreground">{t('promotions.edit.noConfig')}</p>;
    case 'percentage_off_cart':
      return (
        <div className={grid}>
          <AmountField label={percent} value={action.percent} onChange={(v) => onChange({ ...action, percent: v })} />
        </div>
      );
    case 'amount_off_cart':
      return (
        <div className={grid}>
          <AmountField label={amount} value={action.amount} onChange={(v) => onChange({ ...action, amount: v })} />
          <CurrencyField value={action.currency} onChange={(currency) => onChange({ ...action, currency })} />
        </div>
      );
    case 'buy_x_get_y_free':
      return (
        <div className={grid}>
          <NumberField
            label={t('promotions.actionField.buyQuantity')}
            value={action.buyQuantity}
            onChange={(buyQuantity) => onChange({ ...action, buyQuantity })}
          />
          <NumberField
            label={t('promotions.actionField.freeQuantity')}
            value={action.freeQuantity}
            onChange={(freeQuantity) => onChange({ ...action, freeQuantity })}
          />
          <ActionField label={t('promotions.actionField.target')}>
            {(id) => (
              <Select
                id={id}
                value={action.target}
                onChange={(e) => onChange({ ...action, target: e.target.value as 'cheapest' | 'most_expensive' })}
              >
                <option value="cheapest">{t('promotions.actionTarget.cheapest')}</option>
                <option value="most_expensive">{t('promotions.actionTarget.most_expensive')}</option>
              </Select>
            )}
          </ActionField>
        </div>
      );
    case 'spend_x_percent_off':
      return (
        <div className={grid}>
          <AmountField label={spendStep} value={action.spendStep} onChange={(v) => onChange({ ...action, spendStep: v })} />
          <AmountField label={percent} value={action.percent} onChange={(v) => onChange({ ...action, percent: v })} />
          <CurrencyField value={action.currency} onChange={(currency) => onChange({ ...action, currency })} />
        </div>
      );
    case 'spend_x_amount_off':
      return (
        <div className={grid}>
          <AmountField label={spendStep} value={action.spendStep} onChange={(v) => onChange({ ...action, spendStep: v })} />
          <AmountField label={amount} value={action.amount} onChange={(v) => onChange({ ...action, amount: v })} />
          <CurrencyField value={action.currency} onChange={(currency) => onChange({ ...action, currency })} />
        </div>
      );
    case 'every_nth_product_percent_off':
      return (
        <div className={grid}>
          <NumberField label={t('promotions.actionField.nth')} value={action.nth} onChange={(nth) => onChange({ ...action, nth })} />
          <AmountField label={percent} value={action.percent} onChange={(v) => onChange({ ...action, percent: v })} />
        </div>
      );
    case 'buy_x_units_y_free':
      return (
        <div className={grid}>
          <ActionProductField
            value={action.productId}
            onChange={(productId) => onChange({ ...action, productId })}
            missing={productMissing}
            disabled={disabled}
          />
          <NumberField label={buyUnits} value={action.buyUnits} onChange={(v) => onChange({ ...action, buyUnits: v })} />
          <NumberField
            label={t('promotions.actionField.freeUnits')}
            value={action.freeUnits}
            onChange={(freeUnits) => onChange({ ...action, freeUnits })}
          />
        </div>
      );
    case 'buy_x_units_percent_off':
      return (
        <div className={grid}>
          <ActionProductField
            value={action.productId}
            onChange={(productId) => onChange({ ...action, productId })}
            missing={productMissing}
            disabled={disabled}
          />
          <NumberField label={buyUnits} value={action.buyUnits} onChange={(v) => onChange({ ...action, buyUnits: v })} />
          <AmountField label={percent} value={action.percent} onChange={(v) => onChange({ ...action, percent: v })} />
        </div>
      );
    case 'buy_x_units_amount_off':
      return (
        <div className={grid}>
          <ActionProductField
            value={action.productId}
            onChange={(productId) => onChange({ ...action, productId })}
            missing={productMissing}
            disabled={disabled}
          />
          <NumberField label={buyUnits} value={action.buyUnits} onChange={(v) => onChange({ ...action, buyUnits: v })} />
          <AmountField label={amount} value={action.amount} onChange={(v) => onChange({ ...action, amount: v })} />
          <CurrencyField value={action.currency} onChange={(currency) => onChange({ ...action, currency })} />
        </div>
      );
  }
}

function CurrencyField({ value, onChange }: { value: string; onChange: (v: string) => void }): ReactNode {
  const t = useTranslation('core');
  return (
    <ActionField label={t('promotions.field.currency')}>
      {(id) => <Input id={id} value={value} maxLength={3} onChange={(e) => onChange(e.target.value.toUpperCase())} />}
    </ActionField>
  );
}

/** The one product the action is for; `''` while none is chosen. */
function ActionProductField({
  value,
  onChange,
  missing,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  missing: boolean;
  disabled: boolean;
}): ReactNode {
  const t = useTranslation('core');
  const tp = useTranslation('promotions');
  const noteId = useId();
  /** The picker reads the catalogue; without that right the product is set by its id, as the API takes it. */
  const picks = useAuth().hasPermission('catalog:read');
  /** The name of the product held, read with the right to read promotions. */
  const [labels, setLabels] = useState<Readonly<Record<string, string>>>({});
  /** The picker looks up by itself a product it has no name for, so it waits for the first answer. */
  const [asked, setAsked] = useState(!isUuidShape(value));
  useEffect(() => {
    if (!isUuidShape(value)) return;
    let alive = true;
    promotionsClient
      .ruleTargetProducts([value])
      .then(
        ([product]) => {
          if (alive) setLabels({ [value]: product ? product.name || product.sku : tp('edit.actionProduct.unavailable') });
        },
        () => undefined,
      )
      .finally(() => {
        if (alive) setAsked(true);
      });
    return () => {
      alive = false;
    };
  }, [value, tp]);
  const waiting = picks && !asked;
  const note = missing ? tp('edit.actionProduct.missing') : picks ? undefined : labels[value];
  const described = note === undefined ? undefined : noteId;
  return (
    <ActionField label={t('promotions.actionField.productId')}>
      {(id) => (
        <>
          {picks && !waiting ? (
            <ProductPicker
              mode="select"
              id={id}
              value={value === '' ? null : value}
              onChange={(next) => onChange(next ?? '')}
              rules={ACTION_PRODUCT_RULES}
              knownLabels={labels}
              disabled={disabled}
              invalid={missing}
              ariaDescribedBy={described}
            />
          ) : (
            <Input
              id={id}
              value={waiting ? tp('edit.restrictions.loading') : value}
              onChange={(e) => onChange(e.target.value.trim())}
              disabled={disabled || waiting}
              aria-invalid={missing || undefined}
              aria-describedby={described}
            />
          )}
          {note === undefined ? null : (
            <p id={noteId} className={missing ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              {note}
            </p>
          )}
        </>
      )}
    </ActionField>
  );
}

/**
 * The default export the route declaration's dynamic-import factory takes
 * (`contracts/admin-contribution.md` R6). The named export is kept because the
 * screen is also the subject of this module's own admin tests.
 */
export default PromotionEditPage;
